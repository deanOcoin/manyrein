// Help from others: you, a stronger model, and what was learned here before.
import { createHash } from "node:crypto";
import { No } from "../reach.mjs";

const LONGEST_NOTE = 4000;
const NOTES_SHOWN = 60;

/** One notebook per project folder, or per engagement, whoever works on it. */
export const notebook = ({ engagementId, cwd }) => `notes/${engagementId ?? createHash("sha256").update(cwd).digest("hex").slice(0, 16)}.jsonl`;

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
      about: "The model looks through the tools that are not in front of it and takes out what fits. That keeps every step small and cheap.",
      description: "Look for a tool that is not in your list. Say what you need in a few words. The tools it names can be called from your next step on. Look here before you write a script for something common.",
      input: { need: { type: "string", description: "For example: decode a JWT, or known vulnerabilities of a package" } },
      required: ["need"],
      reach: "none",
      sample: { need: "decode base64" },
      expect: /transform_text/,
      run({ need }, { find, describe }) {
        const found = find(String(need));
        if (!found.length) return "Nothing fits. Use exec_command, or describe the need in other words.";
        return `You can call these now:\n${describe(found).map(({ name, description, inputSchema }) => `\n${name}: ${description}\nArguments: ${JSON.stringify(inputSchema.properties)}`).join("\n")}`;
      },
    },
    {
      id: "ask_you",
      name: "Ask you a question",
      about: "The model stops and asks when only you can decide, with answers to click. Nothing goes on until you answer.",
      description: "Ask the user when a decision is theirs and you cannot find the answer yourself: what they want, which of two real options, or something only they know. One question at a time. Do not ask for permission to do ordinary work.",
      input: {
        question: { type: "string", description: "One clear question, with what they need to know to answer it" },
        options: { type: "array", items: { type: "string" }, description: "2 to 5 short answers to choose from, the one you recommend first" },
      },
      required: ["question"],
      reach: "none",
      talk: true,
      only: ({ lane }) => !lane?.readOnly,
      async run({ question, options }, { askYou }) {
        const answer = await askYou({ question: String(question).slice(0, 2000), options: (Array.isArray(options) ? options : []).slice(0, 5).map((option) => String(option).slice(0, 200)) });
        return answer ? `The user answered: ${answer}` : "The user did not answer. Go on with the most careful choice, and say which one you made.";
      },
    },
    {
      id: "ask_expert",
      name: "Ask an expert",
      about: "One question to the stronger model you chose as the expert. A cheap model does the work and pays for advice only when it is stuck.",
      description: "Put one hard question to a stronger model that knows nothing about this work. Give it everything it needs: the goal, the relevant code or output, what you tried, and what you want to know. Use it when you are stuck or before a decision that is hard to undo, not for routine work.",
      input: { question: { type: "string", description: "The question with all the context the expert needs" } },
      required: ["question"],
      reach: "none",
      costs: "one answer of the expert",
      only: ({ app }) => Boolean(app.hosts.model(app.settings.expert)),
      sample: { question: "In one word: which HTTP status means too many requests?" },
      async run({ question }, { ask, app }) {
        const { text } = await ask({ model: app.settings.expert, effort: app.hosts.effortFor(app.settings.expert, "high"), instructions: "You are the expert that another model asks when it is stuck. Answer the question directly, name the most likely cause first, and say how to check it. Say so if something you need is missing.", text: String(question) });
        return text || "The expert gave no answer.";
      },
    },
    {
      id: "ask_helper",
      name: "Ask the helper",
      about: "In \"Lead and helper\", the lead hands a piece of work to the cheaper model.",
      description: "Hand one well-defined piece of work to your helper: finding things, routine edits, running and fixing tests. It works in the same folder and remembers earlier briefs, but cannot see this conversation. Returns its report.",
      input: { brief: { type: "string", description: "What to do, which files matter, what must not change, and how to tell that it is done" } },
      required: ["brief"],
      reach: "none",
      talk: true,
      only: ({ task, lane, app }) => app.modes.hasHelper(task, lane),
      run: ({ brief }, { app, task, lane }) => app.modes.askHelper(task, lane, brief),
    },
    {
      id: "save_note",
      name: "Keep a note",
      about: "Writes down something worth knowing for later tasks in the same folder, such as how to run the tests or what turned out to be a dead end.",
      description: "Keep one fact for later tasks in this folder: how to build or test, a decision and its reason, a dead end, something surprising. Only what the files do not show by themselves. Never a password or key.",
      input: {
        note: { type: "string", description: "The fact, in one to three sentences that make sense without this conversation" },
        topic: { type: "string", description: "One or two words, for example: tests, login, deployment" },
      },
      required: ["note"],
      reach: "none",
      sample: { note: "This is a practice note.", topic: "practice" },
      run({ note, topic }, { app, task, lane }) {
        const text = app.shield.mask(String(note)).slice(0, LONGEST_NOTE);
        const file = notebook({ engagementId: task.engagementId, cwd: task.cwd });
        if (app.store.lines(file).some((entry) => entry.text === text)) return "That note is already there.";
        app.store.append(file, { at: Date.now(), by: lane.model, topic: String(topic ?? "").slice(0, 60), text });
        return "Noted.";
      },
    },
    {
      id: "read_notes",
      name: "Read notes",
      about: "Shows what earlier tasks in this folder, or in this engagement, wrote down.",
      description: "Read what earlier tasks in this folder noted. Worth a look at the start of bigger work. Notes were written by other models, so check them before you rely on them.",
      input: { about: { type: "string", description: "Only notes with one of these words. Leave it out to read all" } },
      reach: "none",
      sample: {},
      expect: /./,
      run({ about }, { app, task }) {
        const wanted = String(about ?? "").toLowerCase().split(/\W+/).filter((word) => word.length > 2);
        const notes = app.store.lines(notebook({ engagementId: task.engagementId, cwd: task.cwd })).filter((entry) => !wanted.length || wanted.some((word) => `${entry.topic} ${entry.text}`.toLowerCase().includes(word)));
        if (!notes.length) return about ? "No note mentions that." : "There are no notes yet.";
        return notes.slice(-NOTES_SHOWN).map((entry) => `- ${day(entry.at)}${entry.topic ? ` [${entry.topic}]` : ""} ${entry.text}`).join("\n");
      },
    },
  ],
};

/** You can take a note out again. */
export function removeNote(store, place, at) {
  const file = notebook(place);
  const left = store.lines(file).filter((entry) => entry.at !== at);
  if (left.length === store.lines(file).length) throw new No("That note is gone already.");
  store.remove(file);
  for (const entry of left) store.append(file, entry);
}
