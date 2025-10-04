require("dotenv").config();
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  REST,
  Routes,
  SlashCommandBuilder
} = require("discord.js");
const { createCanvas, registerFont } = require("canvas");
const Database = require("better-sqlite3");

// === Canvas Font ===
try {
  registerFont("C:/Windows/Fonts/arial.ttf", { family: "Arial" });
} catch (e) {
  console.warn("⚠️ Impossible de charger Arial, le rendu sera moins joli.");
}

// === DB ===
const db = new Database("data.sqlite");
db.prepare(`CREATE TABLE IF NOT EXISTS balances (
    userId TEXT,
    guildId TEXT,
    balance INTEGER,
    wins INTEGER,
    losses INTEGER,
    draws INTEGER,
    lastDaily INTEGER,
    quests TEXT,
    PRIMARY KEY(userId, guildId)
)`).run();

// === Client ===
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const sessions = new Map();

// === Constantes ===
const suits = ["♠", "♥", "♦", "♣"];
const values = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const QUESTS = {
  play5: { desc: "Jouer 5 parties", progress: "played", goal: 5, reward: 500 },
  win3: { desc: "Gagner 3 parties", progress: "wins", goal: 3, reward: 1000 }
};

// === Canvas ===
function drawCard(ctx, card, x, y) {
  ctx.fillStyle = "#fff";
  ctx.fillRect(x, y, 80, 120);

  ctx.strokeStyle = "#000";
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, 80, 120);

  ctx.fillStyle = ["♥", "♦"].includes(card.suit) ? "#d00" : "#000";
  ctx.font = "bold 22px Arial";
  ctx.fillText(card.value, x + 10, y + 30);
  ctx.fillText(card.suit, x + 10, y + 60);
}

function renderHands(playerHand, dealerHand, hideDealer) {
  const width = Math.max(300, 100 + Math.max(playerHand.length, dealerHand.length) * 90);
  const canvas = createCanvas(width, 320);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#064420";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#fff";
  ctx.font = "bold 24px Arial";
  ctx.fillText("Croupier", 20, 30);
  dealerHand.forEach((card, i) => {
    if (i === 0 && hideDealer) {
      ctx.fillStyle = "#222";
      ctx.fillRect(20 + i * 90, 50, 80, 120);
      ctx.strokeStyle = "#000";
      ctx.strokeRect(20 + i * 90, 50, 80, 120);
    } else {
      drawCard(ctx, card, 20 + i * 90, 50);
    }
  });

  ctx.fillStyle = "#fff";
  ctx.font = "bold 24px Arial";
  ctx.fillText("Vous", 20, 220);
  playerHand.forEach((card, i) => {
    drawCard(ctx, card, 20 + i * 90, 240);
  });

  return canvas.toBuffer();
}

// === Blackjack Logic ===
function createDeck() {
  const deck = [];
  for (const suit of suits) for (const value of values) deck.push({ suit, value });
  return deck.sort(() => Math.random() - 0.5);
}

function getHandValue(hand) {
  let value = 0, aces = 0;
  for (const card of hand) {
    if (card.value === "A") { aces++; value += 11; }
    else if (["J", "Q", "K"].includes(card.value)) value += 10;
    else value += parseInt(card.value);
  }
  while (value > 21 && aces > 0) { value -= 10; aces--; }
  return value;
}

// === DB Utils ===
function getBalance(userId, guildId) {
  const row = db.prepare("SELECT * FROM balances WHERE userId=? AND guildId=?").get(userId, guildId);
  if (!row) {
    const quests = JSON.stringify({ played: 0, wins: 0, claimed: {} });
    db.prepare("INSERT INTO balances (userId, guildId, balance, wins, losses, draws, lastDaily, quests) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(userId, guildId, 1000, 0, 0, 0, 0, quests);
    return { balance: 1000, wins: 0, losses: 0, draws: 0, lastDaily: 0, quests };
  }
  return row;
}

function updateStats(userId, guildId, result, balance) {
  const user = getBalance(userId, guildId);
  let { wins, losses, draws } = user;
  if (result === "win") wins++;
  else if (result === "loss") losses++;
  else if (result === "draw") draws++;
  const quests = JSON.parse(user.quests);
  quests.played = (quests.played || 0) + 1;
  if (result === "win") quests.wins = (quests.wins || 0) + 1;
  db.prepare("UPDATE balances SET balance=?, wins=?, losses=?, draws=?, quests=? WHERE userId=? AND guildId=?")
    .run(balance, wins, losses, draws, JSON.stringify(quests), userId, guildId);
}

// === Embeds ===
function buildEmbed(user, bet, playerHand, dealerHand, hideDealer, result, balance) {
  const playerValue = getHandValue(playerHand);
  const dealerValue = hideDealer ? "??" : getHandValue(dealerHand);
  const img = new AttachmentBuilder(renderHands(playerHand, dealerHand, hideDealer), { name: "game.png" });

  const embed = new EmbedBuilder()
    .setTitle("🎲 Blackjack")
    .setDescription(result ? `Résultat: **${result.toUpperCase()}**` : `Mise: **${bet}** coins`)
    .addFields(
      { name: "Vos cartes", value: `${playerValue}`, inline: true },
      { name: "Croupier", value: `${dealerValue}`, inline: true },
      { name: "Balance", value: `${balance} 💰`, inline: false }
    )
    .setImage("attachment://game.png")
    .setFooter({ text: "Blackjack par Fvnz - CoubertinCasino" });

  return { embed, files: [img] };
}

// === Replay Buttons ===
function replayButtons(bet) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`replay_same_${bet}`).setLabel("🔄 Rejouer même mise").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("replay_new").setLabel("✏️ Nouvelle mise").setStyle(ButtonStyle.Secondary)
  );
}

// === Fonction pour démarrer une partie ===
async function startBlackjack(interaction, bet) {
  const user = getBalance(interaction.user.id, interaction.guild.id);

  if (sessions.has(interaction.user.id)) return interaction.reply("❌ Partie déjà en cours !");
  if (bet > user.balance || bet <= 0) return interaction.reply("❌ Mise invalide ou fonds insuffisants.");

  let deck = createDeck();
  let playerHand = [deck.pop(), deck.pop()];
  let dealerHand = [deck.pop(), deck.pop()];

  sessions.set(interaction.user.id, { deck, playerHand, dealerHand, bet });

  const { embed, files } = buildEmbed(interaction.user, bet, playerHand, dealerHand, true, null, user.balance);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("hit").setLabel("Hit").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("stand").setLabel("Stand").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("double").setLabel("Double").setStyle(ButtonStyle.Success)
  );

  await interaction.reply({ embeds: [embed], files, components: [row] });
}

// === Ready ===
client.once("ready", async () => {
  console.log(`✅ Connecté en tant que ${client.user.tag}`);

  const commands = [
    new SlashCommandBuilder().setName("blackjack").setDescription("Jouer au blackjack")
      .addIntegerOption(o => o.setName("mise").setDescription("Votre mise").setRequired(true)),
    new SlashCommandBuilder().setName("balance").setDescription("Voir votre balance"),
    new SlashCommandBuilder().setName("daily").setDescription("Réclamer votre bonus quotidien"),
    new SlashCommandBuilder().setName("quests").setDescription("Voir vos quêtes"),
    new SlashCommandBuilder().setName("leaderboard").setDescription("Classement du serveur"),
  ].map(c => c.toJSON());

  const rest = new REST({ version: "10" }).setToken(process.env.BOT_TOKEN);
  try {
    console.log("🔄 Mise à jour des commandes slash...");
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
    console.log("✅ Commandes mises à jour !");
  } catch (e) {
    console.error(e);
  }
});

// === Interactions ===
client.on("interactionCreate", async interaction => {
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === "blackjack") {
      const bet = interaction.options.getInteger("mise");
      return startBlackjack(interaction, bet);
    }

    if (interaction.commandName === "balance") {
      const user = getBalance(interaction.user.id, interaction.guild.id);
      await interaction.reply(`💰 Balance : **${user.balance}** coins`);
    }

    if (interaction.commandName === "daily") {
      const user = getBalance(interaction.user.id, interaction.guild.id);
      const now = Date.now();
      if (now - user.lastDaily < 86400000) return interaction.reply("⏳ Daily déjà réclamé aujourd’hui !");
      const reward = 500;
      const newBalance = user.balance + reward;
      db.prepare("UPDATE balances SET balance=?, lastDaily=? WHERE userId=? AND guildId=?")
        .run(newBalance, now, interaction.user.id, interaction.guild.id);
      await interaction.reply(`🎁 Tu as reçu **${reward}** coins ! Nouvelle balance : **${newBalance}** 💰`);
    }

    if (interaction.commandName === "quests") {
      const user = getBalance(interaction.user.id, interaction.guild.id);
      const quests = JSON.parse(user.quests);
      let msg = "";
      for (const [key, q] of Object.entries(QUESTS)) {
        const progress = quests[q.progress] || 0;
        const claimed = quests.claimed?.[key];
        if (progress >= q.goal && !claimed) {
          msg += `✅ **${q.desc}** — Récompense prête ! (/quests pour la réclamer)\n`;
          quests.claimed = { ...(quests.claimed || {}), [key]: true };
          const newBal = user.balance + q.reward;
          db.prepare("UPDATE balances SET balance=?, quests=? WHERE userId=? AND guildId=?")
            .run(newBal, JSON.stringify(quests), interaction.user.id, interaction.guild.id);
        } else {
          msg += `🔸 ${q.desc} — ${progress}/${q.goal}\n`;
        }
      }
      await interaction.reply(msg || "Aucune quête pour l’instant.");
    }

    if (interaction.commandName === "leaderboard") {
      const rows = db.prepare("SELECT * FROM balances WHERE guildId=? ORDER BY balance DESC LIMIT 10").all(interaction.guild.id);
      const desc = rows.map((r, i) => `**#${i + 1}** <@${r.userId}> — ${r.balance} 💰`).join("\n");
      const embed = new EmbedBuilder()
        .setTitle("🏆 Leaderboard du serveur")
        .setDescription(desc || "Personne n’a encore joué.")
        .setFooter({ text: "Blackjack par Fvnz - CoubertinCasino" });
      await interaction.reply({ embeds: [embed] });
    }
  }

  // === Boutons Blackjack ===
  if (interaction.isButton()) {
    const session = sessions.get(interaction.user.id);

    // Replay / New Bet
    if (interaction.customId.startsWith("replay_same_")) {
      const bet = parseInt(interaction.customId.split("_")[2]);
      return startBlackjack(interaction, bet);
    }

    if (interaction.customId === "replay_new") {
      const modal = new ModalBuilder().setCustomId("newBetModal").setTitle("Nouvelle mise");
      const input = new TextInputBuilder().setCustomId("betInput").setLabel("Mise").setStyle(TextInputStyle.Short).setRequired(true);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
      return interaction.showModal(modal);
    }

    if (!session) return interaction.reply({ content: "❌ Pas de partie en cours.", ephemeral: true });

    const user = getBalance(interaction.user.id, interaction.guild.id);
    let { deck, playerHand, dealerHand, bet } = session;

    if (interaction.customId === "hit") {
      playerHand.push(deck.pop());
      if (getHandValue(playerHand) > 21) {
        user.balance -= bet;
        updateStats(interaction.user.id, interaction.guild.id, "loss", user.balance);
        const { embed, files } = buildEmbed(interaction.user, bet, playerHand, dealerHand, false, "loss", user.balance);
        sessions.delete(interaction.user.id);
        return interaction.update({ embeds: [embed], files, components: [replayButtons(bet)] });
      }
    }

    if (interaction.customId === "stand" || interaction.customId === "double") {
      if (interaction.customId === "double") {
        if (bet * 2 > user.balance) return interaction.reply({ content: "❌ Pas assez d’argent pour doubler !", ephemeral: true });
        bet *= 2;
        playerHand.push(deck.pop());
      }

      while (getHandValue(dealerHand) < 17) dealerHand.push(deck.pop());

      let result;
      const playerVal = getHandValue(playerHand);
      const dealerVal = getHandValue(dealerHand);

      if (playerVal > 21) { result = "loss"; user.balance -= bet; }
      else if (dealerVal > 21 || playerVal > dealerVal) { result = "win"; user.balance += bet; }
      else if (playerVal < dealerVal) { result = "loss"; user.balance -= bet; }
      else { result = "draw"; }

      updateStats(interaction.user.id, interaction.guild.id, result, user.balance);
      const { embed, files } = buildEmbed(interaction.user, bet, playerHand, dealerHand, false, result, user.balance);
      sessions.delete(interaction.user.id);
      return interaction.update({ embeds: [embed], files, components: [replayButtons(bet)] });
    }

    const { embed, files } = buildEmbed(interaction.user, bet, playerHand, dealerHand, true, null, user.balance);
    await interaction.update({ embeds: [embed], files });
  }

  // === Modal Submit ===
  if (interaction.isModalSubmit() && interaction.customId === "newBetModal") {
    const bet = parseInt(interaction.fields.getTextInputValue("betInput"));
    return startBlackjack(interaction, bet);
  }
});

client.login(process.env.BOT_TOKEN);
