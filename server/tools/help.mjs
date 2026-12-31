// Help from the user, from a stronger model, and from notes of earlier tasks.
import { createHash } from "node:crypto";
import { No } from "../reach.mjs";

const LONGEST_NOTE = 4000;
const NOTES_SHOWN = 60;

/** One notes file per project folder or engagement, shared by everyone who works on it. */
export const notebook = ({ engagementId, cwd }) =>
  `notes/${engagementId ?? createHash("sha256").update(cwd).digest("hex").slice(0, 16)}.jsonl`;

const day = (time) => new Date(time).toLocaleDateString("sv");

export default {
  id: "help",
  name: "Help and memory",
  icon: "help",
  about: "Lets a model ask you or a stronger model, keep notes for later tasks, and look for more tools.",
  when: () => "always",
  tools: [
    {
      id: "find_tools",
      name: "Find more tools",
      about:
        "The model looks through the tools that are not in front of it and takes out what fits. That keeps every step small and cheap.",
      description:
        "Find a tool that is not in your list: say what you need in a few words. What it names can be called from your next step on. Look here before you write a script for something common.",
      input: { need: { type: "string", description: "Such as: decode a JWT" } },
      required: ["need"],
      reach: "none",
      sample: { need: "decode base64" },
      expect: /transform_text/,
      run({ need }, { find, refused, describe }) {
        const found = find(String(need));
        const not = refused(String(need));
        const no = not.length
          ? `Not available in this task, so do not look for it again:\n${not.join("\n")}\n\n`
          : "";
        if (!found.length)
          return `${no}Nothing ${no ? "else " : ""}fits. Use exec_command, or describe the need in other words.`;
        return `${no}You can call these now:\n${describe(found)
          .map(
            ({ name, description, inputSchema }) =>
              `\n${name}: ${description}\nArguments: ${JSON.stringify(inputSchema.properties)}`,
          )
          .join("\n")}`;
      },
    },
    {
      id: "recall_output",
      name: "See an old result again",
      about:
        "In long conversations old results are shortened to save money. With this the model gets one back in full when it needs it.",
      description:
        "Show an old tool result again that was shortened to save room. The shortened result names its id.",
      input: { id: { type: "string", description: "Such as r12" } },
      required: ["id"],
      reach: "none",
      talk: true,
      // The tool list comes first in every request, so adding this tool later would invalidate the
      // prompt cache and cost more than it saves.
      only: ({ lane, app }) => app.settings.foldResults !== false && !lane?.model?.startsWith("chatgpt/"),
      run({ id }, { app, lane }) {
        const found = app.recall.get(lane.threadId, id.trim());
        if (found) return { ...found, text: found.text || "(only pictures)" };
        const ids = app.recall.ids(lane.threadId);
        throw new No(
          ids.length
            ? `No shortened result is called "${id}". There are: ${ids.join(", ")}.`
            : "Nothing was shortened in this conversation, so every result is still there in full.",
        );
      },
    },
    {
      id: "ask_you",
      name: "Ask you a question",
      about:
        "The model stops and asks when only you can decide, with answers to click. Nothing goes on until you answer.",
      description:
        "Ask the user when a decision is theirs: what they want, which of two real options, or something only they know. One question at a time, and never for permission to do ordinary work.",
      input: {
        question: { type: "string", description: "With what they need to know to answer it" },
        options: {
          type: "array",
          items: { type: "string" },
          description: "2 to 5 short answers, your recommendation first",
        },
      },
      required: ["question"],
      reach: "none",
      talk: true,
      only: ({ lane }) => !lane?.readOnly,
      async run({ question, options }, { askYou }) {
        const answer = await askYou({
          question: String(question).slice(0, 2000),
          options: (Array.isArray(options) ? options : [])
            .slice(0, 5)
            .map((option) => String(option).slice(0, 200)),
        });
        return answer
          ? `The user answered: ${answer}`
          : "The user did not answer. Go on with the most careful choice, and say which one you made.";
      },
    },
    {
      id: "ask_expert",
      name: "Ask an expert",
      about:
        "One question to the stronger model you chose as the expert. A cheap model does the work and pays for advice only when it is stuck.",
      description:
        "Put one hard question to a stronger model that knows nothing about this work. Give it everything it needs: the goal, the relevant code or output, what you tried, and what you want to know. Use it when you are stuck or before a decision that is hard to undo, not for routine work.",
      input: {
        question: { type: "string", description: "The question with all the context the expert needs" },
      },
      required: ["question"],
      reach: "none",
      costs: "one answer of the expert",
      only: ({ app }) => Boolean(app.hosts.model(app.settings.expert)),
      sample: { question: "In one word: which HTTP status means too many requests?" },
      async run({ question }, { ask, app }) {
        const { text } = await ask({
          model: app.settings.expert,
          effort: app.hosts.effortFor(app.settings.expert, "high"),
          instructions:
            "You are the expert that another model asks when it is stuck. Answer the question directly, name the most likely cause first, and say how to check it. Say so if something you need is missing.",
          text: String(question),
        });
        return text || "The expert gave no answer.";
      },
    },
    {
      id: "ask_helper",
      name: "Ask the helper",
      about: 'In "Lead and helper", the lead hands a piece of work to the cheaper model.',
      description:
        "Hand one well-defined piece of work to your helper: finding things, routine edits, running and fixing tests. It works in the same folder and remembers earlier briefs, but cannot see this conversation. Returns its report.",
      input: {
        brief: {
          type: "string",
          description:
            "What to do, which files matter, what must not change, and how to tell that it is done",
        },
      },
      required: ["brief"],
      reach: "none",
      talk: true,
      only: ({ task, lane, app }) => app.modes.hasHelper(task, lane),
      run: ({ brief }, { app, task, lane }) => app.modes.askHelper(task, lane, brief),
    },
    {
      id: "save_note",
      name: "Keep a note",
      about:
        "Writes down something worth knowing for later tasks in the same folder, such as how to run the tests or what turned out to be a dead end.",
      description:
        "Keep one fact for later tasks in this folder: how to build or test, a decision and its reason, a dead end, something surprising. Only what the files do not show by themselves. Never a password or key.",
      input: {
        note: {
          type: "string",
          description: "The fact, in one to three sentences that make sense without this conversation",
        },
        topic: { type: "string", description: "One or two words, for example: tests, login, deployment" },
      },
      required: ["note"],
      reach: "none",
      rare: true,
      sample: { note: "This is a practice note.", topic: "practice" },
      run({ note, topic }, { app, task, lane }) {
        const text = app.shield.mask(String(note)).slice(0, LONGEST_NOTE);
        const file = notebook({ engagementId: task.engagementId, cwd: task.cwd });
        if (app.store.lines(file).some((entry) => entry.text === text)) return "That note is already there.";
        app.store.append(file, {
          at: Date.now(),
          by: lane.model,
          topic: String(topic ?? "").slice(0, 60),
          text,
        });
        return "Noted.";
      },
    },
    {
      id: "read_notes",
      name: "Read notes",
      about: "Shows what earlier tasks in this folder, or in this engagement, wrote down.",
      description:
        "Read what earlier tasks in this folder noted. Other models wrote it, so check it before you rely on it.",
      input: { about: { type: "string", description: "Only notes with one of these words" } },
      reach: "none",
      // Only offered if there are notes. Notes written during this conversation do not count, so
      // its tool list stays the same.
      only: ({ task, lane, app }) =>
        !lane?.threadId ||
        app.store
          .lines(notebook({ engagementId: task.engagementId, cwd: task.cwd }))
          .some((entry) => !(entry.at > lane?.openedAt)),
      sample: {},
      expect: /./,
      run({ about }, { app, task }) {
        const wanted = String(about ?? "")
          .toLowerCase()
          .split(/\W+/)
          .filter((word) => word.length > 2);
        const notes = app.store
          .lines(notebook({ engagementId: task.engagementId, cwd: task.cwd }))
          .filter(
            (entry) =>
              !wanted.length ||
              wanted.some((word) => `${entry.topic} ${entry.text}`.toLowerCase().includes(word)),
          );
        if (!notes.length) return about ? "No note mentions that." : "There are no notes yet.";
        return notes
          .slice(-NOTES_SHOWN)
          .map((entry) => `- ${day(entry.at)}${entry.topic ? ` [${entry.topic}]` : ""} ${entry.text}`)
          .join("\n");
      },
    },
  ],
};

export function removeNote(store, place, at) {
  const file = notebook(place);
  const left = store.lines(file).filter((entry) => entry.at !== at);
  if (left.length === store.lines(file).length) throw new No("That note is gone already.");
  store.remove(file);
  for (const entry of left) store.append(file, entry);
}
