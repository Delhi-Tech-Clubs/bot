// const channel_id = "1540568102490742875";

// export async function count(message) {
//   if (message.author.bot || message.channel.id !== channel_id) return;

//   const num = Number(message.content.trim());

//   const prev = (
//     await message.channel.messages.fetch({ limit: 1, before: message.id })
//   ).first();

//   const expected = prev ? Number(prev.content.trim()) + 1 : 1;
//   //testing..
//   console.log(`Count expected: ${expected}`);

//   if (num === expected) {
//     message.react("dtcc:1542895871610462248");
//   } else {
//     message.delete();
//   }
// }





const CHANNEL_ID = "1540568102490742875";

const OK_EMOJI_ID = "1542895871610462248";
const BAD_EMOJI_ID = "1560344031777783908";

const STATE_KEY = Symbol.for("discord-counting-bot.state");
const MAX_PROCESSED_MESSAGES = 10000;

// Shared state across this client's counting handlers.
function getState(client) {
  if (!client[STATE_KEY]) {
    client[STATE_KEY] = {
      current: -1n,
      lastUser: null,
      initialized: false,
      queue: Promise.resolve(),
      processed: new Set()
    };
  }

  return client[STATE_KEY];
}

// Check whether the bot reacted with a particular emoji.
function hasBotReaction(message, emojiId) {
  return message.reactions.cache.some(
    reaction =>
      reaction.emoji.id === emojiId && reaction.me
  );
}

// Recover the previous counting state after a restart.
async function init(message, state) {
  let before = message.id;
  const botId = message.client.user?.id;

  for (let page = 0; page < 10; page++) {
    const messages = await message.channel.messages.fetch({
      limit: 100,
      before
    });

    if (messages.size === 0) break;

    const sorted = [...messages.values()].sort(
      (a, b) => b.createdTimestamp - a.createdTimestamp
    );

    for (const prev of sorted) {

      // Detect the bot's previous reset notification.
      if (
        prev.author.id === botId &&
        prev.content.includes("MF broke it at") &&
        prev.content.includes("Start again from **0**")
      ) {
        state.current = -1n;
        state.lastUser = null;
        state.initialized = true;
        return;
      }

      if (prev.author.bot) continue;

      const text = prev.content.trim();

      if (!/^\d+$/.test(text)) continue;

      // BAD takes priority if both reactions somehow exist.
      if (hasBotReaction(prev, BAD_EMOJI_ID)) {
        state.current = -1n;
        state.lastUser = null;
        state.initialized = true;
        return;
      }

      if (hasBotReaction(prev, OK_EMOJI_ID)) {
        state.current = BigInt(text);
        state.lastUser = prev.author.id;
        state.initialized = true;
        return;
      }
    }

    before = sorted[sorted.length - 1].id;

    if (messages.size < 100) break;
  }

  // No previous valid count found.
  state.current = -1n;
  state.lastUser = null;
  state.initialized = true;
}

// Process an individual counting message.
async function processCount(message, state) {
  const text = message.content.trim();

  // Only numbers are allowed.
  if (!/^\d+$/.test(text)) {
    await message.delete().catch(console.error);
    return;
  }

  // Recover state only once.
  if (!state.initialized) {
    await init(message, state);
  }

  const num = BigInt(text);
  const sameUser = message.author.id === state.lastUser;

  // Correct count from a different user.
  if (num === state.current + 1n && !sameUser) {

    try {
      await message.react(OK_EMOJI_ID);
    } catch (error) {
      console.error("OK reaction failed:", error);
    }

    state.current = num;
    state.lastUser = message.author.id;

    console.log(
      `[COUNT] ${num} accepted | ${message.author.tag}`
    );

    return;
  }

  // Incorrect count.
  const broke = state.current >= 0n
    ? state.current.toString()
    : "0";

  state.current = -1n;
  state.lastUser = null;

  try {
    await message.react(BAD_EMOJI_ID);
  } catch (error) {
    console.error("BAD reaction failed:", error);
  }

  await message.channel.send(
    `${message.author} MF broke it at **${broke}**${
      sameUser
        ? " (, you can't count twice in a row dumbass)"
        : ""
    }. Start again from **0**.`
  ).catch(console.error);

  console.log(
    `[COUNT] Broken at ${broke} | ${message.author.tag}`
  );
}

// Main exported function.
export function count(message) {
  if (
    message.author.bot ||
    message.channel.id !== CHANNEL_ID
  ) {
    return Promise.resolve();
  }

  const state = getState(message.client);

  // IMPORTANT: Ignore duplicate delivery of the same message.
  if (state.processed.has(message.id)) {
    console.log(`[COUNT] Duplicate ignored: ${message.id}`);
    return state.queue;
  }

  state.processed.add(message.id);

  // Prevent the processed-message cache from growing forever.
  if (state.processed.size > MAX_PROCESSED_MESSAGES) {
    const oldest = state.processed.values().next().value;
    state.processed.delete(oldest);
  }

  // Process messages sequentially.
  state.queue = state.queue
    .then(() => processCount(message, state))
    .catch(error => {
      // Allow a failed message to be retried if delivered again.
      state.processed.delete(message.id);
      console.error("[COUNT] Processing error:", error);
    });

  return state.queue;
}
