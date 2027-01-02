// All tooltip texts: [title, what it does and when it matters]. Keep them to two or three
// short sentences that a newcomer understands.
export const WORDS = {
  // Frame
  getGit: ["Get Git for Windows", "Opens the download page. Manyrein uses git to remember how your files looked before each request."],
  setupSandbox: [
    "Set up the Windows sandbox",
    "Windows asks for permission once. The sandbox keeps commands inside your project and decides what they reach on the network. If you cancel, you can come back here and try again.",
  ],
  newTask: [
    "New task",
    "Start fresh work in any folder. Each task keeps its own conversation, models, limits and costs.",
  ],
  taskItem: [
    "Task",
    "Click to open it. The word on the right says whether it is working, asks for permission, or waits for a choice from you.",
  ],
  navModels: [
    "Models and keys",
    "Add or change the keys of the services you pay, see prices, and star the models you like.",
  ],
  navSecurity: [
    "Security work",
    "Engagements with an enforced scope, findings, the evidence log and reports.",
  ],
  localFindings: [
    "Your own findings",
    "What you found yourself, together by project. Look up a CWE number, score the severity and save a report. No model sees it.",
  ],
  newLocalFinding: [
    "New finding",
    "Write down what you found and how to fix it. Use the same project name to keep findings together.",
  ],
  localMarkdown: ["Markdown report", "Save all findings for this project, including the ones you fixed."],
  localSarif: ["SARIF report", "Save the open findings for this project. A file and line number help an editor show where each one belongs."],
  navSpending: ["Spending", "What each model has cost you, how fast it is, and how you rated its work."],
  navSettings: ["Settings", "Theme, privacy protections, automatic host switching and ChatGPT sign-in."],
  navTools: [
    "Tools",
    "Everything models can use here, whether it was shown to work, the Linux machines, and extra tool servers.",
  ],
  navActivity: [
    "Activity",
    "Everything that really happened on this computer: commands, file changes, tools, and who allowed them.",
  ],
  sidebar: ["Sidebar", "Shows or hides the list of tasks and pages."],
  palette: ["Find anything", "Jump to a task, a page, a tool, a model or a command by typing a few letters."],
  explain: [
    "Explain mode",
    "Outlines everything that has an explanation. While it is on, clicking something explains it instead of using it. Press Esc to leave.",
  ],
  panelToggle: [
    "Details panel",
    "Shows or hides changed files, what fills the context, and costs for this task.",
  ],
  deleteTask: ["Delete task", "Permanently removes this task and its local conversation after confirmation. Your project files stay in place."],
  taskFilter: ["Filter tasks", "Find a task by name or project folder. Archived tasks are listed separately."],
  archives: ["Archived tasks", "Show tasks you put away. Restore one to continue it or delete it permanently."],
  restoreTask: ["Restore task", "Bring this task back to the active list."],
  archive: [
    "Archive task",
    "Takes the task off the list, and stops it if it is still working. The project's files stay exactly as they are.",
  ],
  taskName: ["Task name", "Click to rename it."],
  earlier: [
    "Earlier parts",
    "Very long conversations show their newest parts first, so the page stays quick. Nothing is lost.",
  ],
  jump: ["Latest", "Jumps back to the newest part and follows it again."],
  notify: [
    "Notifications",
    "Shows a system notification when a task finishes or needs an answer while you are in another window.",
  ],
  close: ["Close", "Closes this without changing anything."],

  // Composer
  folder: [
    "Project folder",
    "The one folder this task may work in. Commands start here, and with the default access nothing outside it can be changed.",
  ],
  mode: [
    "Way of working",
    "How the request is handled: by one model, by a team that plans and checks, or by several models competing. The graph view shows its steps.",
  ],
  viewSimple: [
    "Simple view",
    "Pick a way of working by what matters most. A graph of your own shows up as the preset it comes closest to, with your changes listed.",
  ],
  viewGraph: [
    "Graph view",
    "The same way of working, step by step: who does what, in which order, and what happens when something fails. You can change all of it.",
  ],
  viewTalk: ["Chat", "The conversation, with everything the models say and do."],
  viewTaskGraph: [
    "Graph",
    "The steps of this request. While it runs, each one lights up with its time and cost. Afterwards you can change the steps for the next request.",
  ],
  drawOwn: [
    "Draw your own",
    "Opens the graph with your request and one step. Add models, checks, questions to you or any tool, and connect them.",
  ],
  ownVersion: [
    "Your version",
    "It is saved by itself and listed under Yours. The preset it came from stays as it was.",
  ],
  ownSteps: [
    "Steps",
    "Every step in order, with the model that does it. Change the model of any step right here.",
  ],
  models: [
    "Models",
    "Who does the work. You can change models in the middle of a task, even to one from a different host; the conversation carries over.",
  ],
  tools: [
    "Tools",
    "What the chosen model can do here: which tools are on, which were shown to work with it, and how often each was used in this task. Nothing in this list is a promise by the host.",
  ],
  effort: [
    "Thinking effort",
    "How long the model may think before it acts. More effort costs more and is slower, but helps on hard problems. Hosts that lack a step use the nearest one.",
  ],
  access: [
    "Access",
    "What commands may touch. The operating system enforces this, so it holds even if a model misbehaves. Folders with passwords and keys stay blocked, except when you switch the sandbox off.",
  ],
  bypass: [
    "Bypass is on",
    "There is no sandbox and no question before anything runs. Stop ends the work at once, and the Activity page lists all that was done. A new task starts with normal access again.",
  ],
  saveSetup: [
    "Save setup",
    "Puts the way of working, the models and the limits into a small file, with the whole graph if it is your own. No keys, no folders and nothing from your tasks.",
  ],
  importSetup: [
    "Import setup",
    "Opens a saved setup. You see everything it brings, commands included, before anything is used.",
  ],
  setupSteps: [
    "What each step is told",
    "The instructions, models and choices of every step, exactly as they stand in the file. Read them if the file is not from you.",
  ],
  setupUse: ["Import and use", "Puts this setup into a new task. Nothing starts until you send a request."],
  setupKeep: ["Only keep the graph", "Adds the graph to your own ones and changes nothing else."],
  nanogpt: [
    "NanoGPT",
    "A service that offers models of nearly every maker for one prepaid balance, without a subscription. The app also uses it for web search and pictures.",
  ],
  cap: [
    "Budget cap",
    "A hard limit in dollars for this task. Each answer may only be as long as the remaining budget can pay for. When too little is left for a useful one, the work pauses and asks you.",
  ],
  private: [
    "Private routing",
    "Only uses hosts that promise not to keep or train on your data, and tells the host to enforce it. Some models become unavailable.",
  ],
  check: [
    "Check command",
    "A command that succeeds only when the work is right, such as npm test. The app runs it itself, so a model cannot just claim it passed.",
  ],
  attach: [
    "Add an image",
    "Attach a screenshot or picture. You can also paste one. Only models that can see images use it.",
  ],
  run: [
    "Run",
    "Starts the work on your request, the way the graph or the chosen card shows it. Enter does the same.",
  ],
  send: [
    "Send",
    "Starts the work. While a task is running, your message steers it without stopping it. Enter sends, Shift+Enter adds a line.",
  ],
  request: [
    "Your request",
    "Say what you want done, in your own words. Naming files or a way to check the result helps.",
  ],
  queue: [
    "Do this next",
    "Waits until the current work is done and then starts by itself. The shortcut is Cmd or Ctrl with Enter.",
  ],
  queued: ["Waiting messages", "They run one after another once the current work is done."],
  unqueue: ["Remove", "Takes this message off the waiting list."],
  removePicture: ["Remove picture", "Takes this picture out of your message."],
  stop: [
    "Stop",
    "Stops every model working on this task and the commands they started. A program that detached itself can go on, still inside the sandbox. Finished steps stay; you can undo them under Changes.",
  ],
  background: [
    "Still running",
    "The model started this command and left it on, for example a development server. It ends when you end it here, press Stop, or close the app.",
  ],
  nextStep: [
    "Cost of the next step",
    "Everything in the conversation is sent again with each step, so steps get dearer as a task grows. This is an estimate from the current size and the listed price.",
  ],
  usualCost: [
    "What this usually costs",
    "The middle half of what your own requests with this model and way of working have cost so far. A big job can cost much more.",
  ],
  switchCost: [
    "Changing models",
    'Another model has not read this conversation yet, so its host charges the full price for all of it once. "Summarize now" in the Context panel makes it smaller first.',
  ],
  steer: [
    "Steering",
    'The task is running. Enter sends this to the model right away, without starting over. To have it done afterwards instead, use "Do this next".',
  ],
  engagementPick: [
    "Engagement",
    "Ties this task to authorized security work. The network is then limited to that engagement's targets, and commands are logged as evidence.",
  ],
  starter: ["Starter", "Fills in the request for you. Edit it before you send."],
  trust: [
    "Folder instructions",
    "This folder brings its own instructions or settings for agents. Leave them off for code you did not write: they can steer the model or loosen its limits.",
  ],

  // Transcript
  thinking: [
    "Thinking",
    "The model's private reasoning before it answered. Useful to see why it chose something; it is not part of the answer.",
  ],
  command: ["Command", "A command the model ran in the sandbox. Click to see its output."],
  edit: ["File change", "An edit the model made. Green lines were added, red lines removed."],
  tool: ["Tool", "A tool this app gave the model, such as recording a finding or checking ports."],
  receipt: [
    "Receipt",
    "What this turn cost and how long it took. Cached input is text the host had already read, which is much cheaper.",
  ],
  failedCalls: [
    "Failed tool calls",
    "The model tried these and got an error back. That is normal now and then, and it usually corrects itself. If it keeps happening, the Tools menu shows which tool does not fit this model.",
  ],
  estimated: [
    "Estimated",
    "The host did not report exact usage, so this is worked out from the text length.",
  ],
  claimProven: [
    "Backed up",
    "The model said this, and a command that ran after the last file change shows it is true.",
  ],
  claimStale: [
    "Out of date",
    "This was true when it was checked, but files changed afterwards. Ask the model to run the check again.",
  ],
  claimContradicted: [
    "Not true",
    "The model said this, but the last command that checks it reported a failure.",
  ],
  claimUnproven: ["No proof", "The model said this, but it never ran anything that would show it."],
  good: [
    "Good result",
    "Counts toward this model's rating on the Spending page. Only stored on this computer.",
  ],
  bad: [
    "Bad result",
    "Counts against this model's rating on the Spending page. Only stored on this computer.",
  ],
  opinion: [
    "Second opinion",
    "Another model reads this conversation and the changes, and looks for mistakes. It cannot change anything.",
  ],
  copyAnswer: ["Copy", "Copies this answer as text."],
  copyCode: ["Copy", "Copies this block as text."],
  plan: ["Plan", "The model's own to-do list for this task. It updates as steps are finished."],
  checkOutput: ["Check output", "The last part of what your check command printed. The model gets this too."],
  runStep: ["Step", "One model's part of the work. Click to read that conversation."],
  backToMain: ["Back", "Returns to the main conversation."],
  flagged: [
    "Suspicious text",
    "Command output contained text that reads like orders to an AI. It was marked as untrusted before the model saw it.",
  ],
  masked: [
    "Hidden secrets",
    "Passwords and keys found in the conversation were replaced with placeholders before anything left this computer. Commands still get the real values. This prevents accidents; a dishonest model could still encode a value that it uses in a command.",
  ],
  rerouted: [
    "Switched host",
    "The first host could not answer, so the same model continued on another host you have a key for. You can turn this off in Settings.",
  ],
  blocked: [
    "Blocked address",
    "The network lock stopped a connection that is outside what this task may reach.",
  ],

  // Approvals
  approve: ["Allow once", "Runs exactly this command, one time."],
  approveTask: [
    "Allow for this task",
    "Runs it, and does not ask again for the same command in this task, as long as the scripts it names stay as they are now. For an extra tool, this covers the same call.",
  ],
  decline: ["Do not allow", "The command does not run. The model is told and looks for another way."],
  leaveOnce: ["Allow once", "Lets this one action happen. The next one asks again."],
  leaveTask: [
    "Allow for this task",
    "Does not ask again for this program or website in this task. Other programs still ask.",
  ],
  leaveNo: ["Do not allow", "Nothing happens. The model is told and has to do without it."],
  answerOption: ["Answer", "Sends this answer, and the work goes on with it."],
  answerOwn: ["In your own words", "What you write here reaches the model exactly as it is."],
  answerSkip: ["No answer", "The model goes on with the most careful choice, or the flow stops here."],
  risk: ["What this does", "Worked out from the command itself, not from what the model says about it."],
  safetyCheck: [
    "Safety check",
    "In an engagement every command is reviewed before it runs. This one could have an effect on the target that you should decide about.",
  ],

  raiseCap: ["Raise the cap", "The model goes on exactly where it paused."],
  stopAtCap: [
    "Stop here",
    "Ends this step. The conversation and all changes stay, and you can continue later.",
  ],

  // Tests first
  testPlan: [
    "Test plan",
    "What the tests check, in plain words. They fail now because the work is not done yet. Good tests decide how good the result will be.",
  ],
  startBuild: [
    "Lock and build",
    "Makes these test files read-only for the builder, then lets it work until they pass. The app compares the files afterwards as well.",
  ],

  // Race
  firstWins: [
    "First one wins",
    "Saves the cost of the slower racers. Leave it off if you want to compare several good results.",
  ],
  candidate: ["Result", "One racer's changes. They exist only in its own copy until you choose it."],
  choose: [
    "Use this one",
    "Copies these changes into your folder and deletes the other copies. You can still undo it.",
  ],
  judgePick: [
    "Suggestion",
    "If only one result passes your check, it is suggested. Otherwise a separate model compares them twice, in both orders, without knowing who made them. The choice is yours.",
  ],
  checkPassed: ["Check passed", "The app ran your check command on this copy and it succeeded."],
  checkFailed: ["Check failed", "The app ran your check command on this copy and it failed."],

  // Panel
  changes: [
    "Changes",
    "Every file this task changed, however it was changed, compared with a checkpoint from before each request. Files that git ignores and installed packages are not in it.",
  ],
  undo: [
    "Undo",
    "Puts the files and the conversation back to before this request, including new and deleted files. Later requests go with it. Your own edits to other files, files that git ignores and your git history stay, and you can bring the files back. Works for 30 days.",
  ],
  since: [
    "Changed in between",
    "These files are different from when the last request ended. You, another task, or a program that a model left running changed them.",
  ],
  undone: ["Undone", "This request and its changes were taken back. The model does not remember it."],
  bringBack: ["Bring back", "Puts that state of the files in your folder. The current state is saved first."],
  runSteps: ["Steps", "Who did what for this request, how long it took and what it cost. Click to open or close."],
  taskFlow: [
    "Steps",
    "How far the last request is, step by step. Click a step to read what it said, or the picture to see it large.",
  ],
  taskBrowser: ["Browser", "The page that the model has open right now."],
  widenPanel: [
    "Larger or smaller",
    "Gives the page more than half of the window, or puts it back to the side.",
  ],
  closeBrowser: ["Close the browser", "Closes the page. The model can open a new one when it needs it."],
  folded: [
    "Shortened results",
    "Old tool results are cut to their start and end, because the whole conversation is paid for again at every step. The model can call any of them back.",
  ],
  context: [
    "Context",
    "What the model was sent with its last step. When it fills up, older parts are summarized automatically.",
  ],
  contextPart: [
    "Share of the context",
    "Large command results are usually what fills it. Asking for shorter output keeps later steps cheaper.",
  ],
  compact: [
    "Summarize now",
    "Replaces the older conversation with a summary, so the next steps are cheaper. This happens by itself at 250,000 tokens. Exact details from earlier can get lost.",
  ],
  notes: [
    "Notes",
    "Facts that models wrote down here for later tasks, such as how to run the tests. A model reads them only when it looks for them.",
  ],
  removeNote: ["Remove note", "Deletes it for good. Later tasks will not see it."],
  cost: ["Cost", "What this task has cost so far, by model and host."],
  taskFindings: ["Findings", "Security issues recorded for this engagement."],

  // Models
  search: ["Search", "Matches the model's name, its maker and the host."],
  star: ["Favourite", "Starred models are listed first."],
  priceIn: [
    "Input price",
    "Dollars per million tokens the model reads. An agent reads its whole conversation again at every step, so this usually matters more than the output price.",
  ],
  priceOut: ["Output price", "Dollars per million tokens the model writes, including its thinking."],
  priceFrom: [
    "From",
    "The cheapest route on this host. The request may go to a dearer one; the receipt shows the real charge.",
  ],
  windowSize: [
    "Context size",
    "How much text the model can keep in view at once. A million tokens is roughly 750,000 words.",
  ],
  codingScore: [
    "Coding score",
    "Artificial Analysis coding agent index, published through OpenRouter. Higher is better.",
  ],
  cyberScore: [
    "Cyber score",
    "Artificial Analysis cyber index. It measures finding, reproducing and patching flaws in source code.",
  ],
  trackRecord: [
    "On your own work",
    "How many of your requests to this model ended well and were not undone. Counted on this computer only.",
  ],
  tagSecurity: [
    "Security model",
    "Made or tuned for security work. Use it only on systems you are allowed to test.",
  ],
  tagPrivacy: [
    "Privacy",
    "Sealed runs in hardware the host itself cannot look into. Private means the host promises to keep nothing. No training means it may keep logs, but does not train on them.",
  ],
  tagVision: ["Sees images", "Accepts screenshots and pictures."],
  tagUnknownTools: [
    "Not confirmed",
    "The host does not say whether this model can use tools, which an agent needs. Press Check tools to find out.",
  ],
  tagRetires: ["Going away", "The host has announced an end date for this model."],
  testModel: [
    "Check tools",
    "Lets the model use every tool once in a practice folder, the same way a task does, and looks at what really happened. Also asks for clean JSON and a harmless security answer. Your project is not touched.",
  ],
  toolChip: ["Tools", "Shown by a check or by real work, not taken from the host's own description."],
  tested: [
    "Your own check",
    "What this model did when you pressed Check tools. A model that declines security work is a poor choice for sweeps.",
  ],
  filterReady: ["Ready to use", "Only shows models from hosts you have a key for."],
  filterSecurity: ["Security models", "Only shows models made or tuned for security work."],
  filterPrivate: [
    "Private",
    "Only shows models marked sealed, private, no training, or running on this computer.",
  ],
  filterVision: ["Sees images", "Only shows models that accept pictures."],
  leaveEmpty: ["Leave empty", "This role is optional. The work is done without it."],
  chooseModel: [
    "Choose",
    "Uses this model for the role you are filling. Nothing is sent until you start or continue the work.",
  ],
  moreHosts: [
    "More hosts",
    'Shows every service this app knows. Any other one can be added under "Your own host".',
  ],
  saveKey: [
    "Check and save",
    "Asks the host whether it knows this key, and only then stores it on this computer. If the host refuses it, the key you had stays in use.",
  ],
  removeKey: [
    "Remove key",
    "Deletes the saved key from this computer. If your shell has one for this host, that one is used again. The key stays valid at the host until you revoke it there.",
  ],
  hostName: ["Name", "How this host appears in lists. Only you see it."],
  sort: [
    "Order",
    "How the list is sorted. Price order uses a typical agent mix of about ten parts reading to one part writing.",
  ],
  refreshModels: [
    "Refresh",
    "Reads every host's current models and prices again. This also happens by itself every six hours.",
  ],
  hostKey: [
    "Key",
    "The app sends it only to this host. It is stored on this computer in a file only you can read, and models never see it.",
  ],
  hostEnvironment: [
    "From your shell",
    "Found in your terminal's settings, so there is nothing to paste. On a Mac it is safer to add the key here and remove it there: commands can read the settings that other programs were started with.",
  ],
  hostBalance: ["Balance", "What is left on this account, as reported by the host."],
  customHost: [
    "Your own host",
    "Any service or server with an OpenAI-compatible address, such as a company gateway or vLLM.",
  ],
  wire: [
    "API type",
    "Choose the format your host expects. Manyrein translates each step and its results automatically.",
  ],
  manualModels: [
    "Model IDs",
    "For hosts without a model catalog, enter the exact model IDs. Leave blank to ask the provider for the list.",
  ],

  // Security
  engagement: [
    "Engagement",
    "One piece of authorized security work: who allowed it, what may be touched, and when.",
  ],
  engagementKind: [
    "Kind of work",
    "Tells the model which ground rules apply. It does not loosen the network lock.",
  ],
  authorization: [
    "Authorization",
    "Who gave permission and where it is written down, such as a contract, ticket or programme page. It is printed in the report.",
  ],
  scope: [
    "In scope",
    "One host per line. Everything else is unreachable, even for tools that ignore proxy settings. A host is in or out as a whole, so lines with a path or port are refused.",
  ],
  exclude: [
    "Never touch",
    "Exceptions inside the scope, such as a production login server. These always win.",
  ],
  dates: ["Dates", "Nothing runs before the first or after the last day."],
  rules: [
    "Extra rules",
    "Told to every model and to the safety check, for example hours, test accounts, a request limit or a header a bug bounty asks for. These are instructions, not a technical lock.",
  ],
  checkMode: [
    "Before each command",
    "The network lock decides where a command can go. This decides what it may do there. Overload tools are refused in every setting.",
  ],
  checker: [
    "Who checks",
    "It sees only the command, your rules and any script it runs, never the conversation. A cheap, fast model is enough.",
  ],
  engagementPrivate: [
    "Private hosts only",
    "What models see of a client's systems is client data. This limits every task here to hosts that promise not to keep it.",
  ],
  passive: [
    "Look only",
    "Allows reading web pages but no request that could change something. A safe first phase.",
  ],
  testScope: [
    "Test the lock",
    "Tries to reach an address outside the scope, both the normal way and by going around the proxy. It should fail both times.",
  ],
  saveEngagement: ["Save", "Changes apply to every task of this engagement from its next step on."],
  removeEngagement: [
    "Remove",
    "Takes the engagement off the list. Its tasks can no longer run; findings and the evidence log stay in the data folder.",
  ],
  confirmAuthorized: [
    "Your responsibility",
    "Testing systems without permission is illegal in most places. The app cannot check this for you.",
  ],
  finding: [
    "Finding",
    "One security issue. It counts only once a replay, a second model or you have reproduced it.",
  ],
  weakness: [
    "Kind of weakness",
    "Looked up in MITRE's CWE list and the OWASP Top 10, not taken from the model.",
  ],
  receiptCheck: [
    "Really printed",
    "The app found this quote in the output of a command that ran here. Findings with made-up evidence are refused.",
  ],
  proof: [
    "Proof",
    "The app itself runs the attack three times and the normal command once, and compares the output. No model decides.",
  ],
  replay: ["Replay proof", "Runs the commands of this proof on the target again, after showing them to you."],
  coverage: ["Coverage", "Worked out from the commands that ran, not from what a model says it did."],
  checklist: [
    "Checklist",
    "Points to look at, for websites, APIs, AI applications, mobile apps, cloud, code and networks. Models tick them off as they work, and so can you.",
  ],
  checklistArea: ["Which list", "The number shows how many points were looked at so far in this engagement."],
  checklistMark: [
    "Result",
    "Clean means tested and nothing found. Points that stay open are listed as not tested.",
  ],
  knowHow: [
    "Know-how",
    "Short guides on every common kind of weakness: where it hides, how to show it without harm, and how to repair it. Models read the same ones.",
  ],
  guideSearch: ["Search", "By name, abbreviation or a word from its description."],
  untouched: [
    "Not looked at",
    "In scope, but its name appears in no command so far. Good to know before you call the work finished.",
  ],
  huntPlan: [
    "Test plan",
    "The scout's suggestions. Your knowledge of the system is worth most here: untick what does not matter and add what is missing.",
  ],
  huntArea: [
    "Area",
    "One hunter works on each area you keep. What you leave out is listed as not tested in the report.",
  ],
  startHunt: [
    "Start testing",
    "Runs one model per area side by side, then has every finding checked by another.",
  ],
  severity: [
    "Severity",
    "Calculated from the CVSS 4.0 details with the official calculator. A model never sets the number.",
  ],
  statusUnverified: ["Not verified", "Reported by one model. Treat it as a lead until it is reproduced."],
  statusConfirmed: ["Confirmed", "The app's replay, a different model or you reproduced it."],
  statusRejected: [
    "Not confirmed",
    "It could not be reproduced. The report lists it separately, because a failed attempt is no proof that the target is safe.",
  ],
  statusFixed: [
    "Fixed",
    "The attack was repeated after the fix and no longer works, while normal use still does.",
  ],
  setStatus: ["Set status", "Overrule the models. Your decision is added to the finding's history."],
  verifyFinding: [
    "Verify",
    "The app replays the proof if there is one. Then a fresh model assumes the report is wrong and tries to show it.",
  ],
  fixFinding: [
    "Fix and retest",
    "One model repairs the code. The app replays the attack, and another model tries variations of it.",
  ],
  evidence: [
    "Evidence log",
    "Every command run in this engagement, who allowed it, and its result. Each entry is locked to the one before it, so a later change is visible.",
  ],
  report: [
    "Report",
    "A finished document with scope, what was and was not tested, confirmed findings with proof, and fixes. Unproven leads are listed separately.",
  ],
  sarif: ["SARIF", "A standard file that GitHub code scanning and most issue trackers can import."],
  declined: [
    "Declined",
    "Some models refuse security work even when it is authorized. The app never rewords your request or switches models behind your back. You decide who does it.",
  ],
  practice: [
    "Practice target",
    "A small website with deliberate mistakes that runs inside this app and only on this computer. Good for trying the security tools and sweeps without touching anyone's system.",
  ],
  practiceStop: ["Stop it", "Ends the practice website. What was found stays."],
  traffic: [
    "Requests",
    "Every web request that the app's tools sent to the targets, with the answers. Open one to read it or to change and send it again.",
  ],
  trafficSearch: ["Search requests", "All words have to appear in the address, method, status or account."],
  sendAgain: [
    "Change and send",
    "Edit any part of an earlier request and send it. What you leave as it is comes from the original, also values that are hidden here.",
  ],
  siteMap: [
    "Site map",
    "The pages, parameters and techniques that the requests so far have shown. Numbers in addresses are folded into {id}.",
  ],
  rate: [
    "Pace",
    "How many requests per second the app's own tools may send. Ten is gentle enough for a normal website. Targets on this computer may be faster.",
  ],
  sweep: [
    "Start a sweep",
    "Opens a new task that maps the scope, shows you a plan, tests it in parallel and verifies every finding.",
  ],

  // Flows
  removeFlow: ["Delete", "Removes this version of yours. The presets cannot be deleted."],
  buildFlow: ["New workflow", "Start a separate workflow. Set the order, instructions, model and file access for each step together."],
  allModels: ["Assign models", "Select one model for these steps. Helpers, partners and race entries keep their own models."],
  moveUp: ["Move up", "Run this step before the previous step."],
  moveDown: ["Move down", "Run this step after the next step."],
  flowPanel: ["Step details", "Show or hide the workflow details to make room on the canvas."],
  flowOverview: ["Workflow overview", "Return to all steps and review any problems."],
  previousStep: ["Previous step", "Show the previous step in the inspector."],
  nextStep: ["Next step", "Show the next step in the inspector."],
  followLive: ["Follow live", "Keep the current step visible as work moves through the graph. Pan or select a step to pause."],
  editNext: ["Edit workflow", "Switch to the editable workflow for the next request. Earlier runs keep their graph."],
  flowName: ["Name", "How it is called in the list of ways of working."],
  flowOrigin: [
    "Closest preset",
    "Worked out by comparing your graph with all presets. The list says what is different, in plain words.",
  ],
  takePlain: [
    "Use the preset",
    "Goes back to the preset without your changes. Your own version stays in the list under Yours.",
  ],
  flowAbout: [
    "What it is good for",
    "One or two sentences. They are shown where you choose a way of working.",
  ],
  flowProblems: [
    "Problems",
    "Worked out from the graph while you draw. Red ones keep the graph from running.",
  ],
  undoEdit: ["Undo", "Takes back the last change to this graph, up to 200 of them."],
  redoEdit: ["Redo", "Does again what you took back."],
  addStep: [
    "Add step",
    "Choose a kind of step, or search all tools of the app. With a step chosen, the new one is connected to it. The key N does the same.",
  ],
  tidyFlow: [
    "Tidy up",
    "Arranges all steps from top to bottom with few crossing lines. Undo brings your own arrangement back.",
  ],
  fitFlow: ["Show all", "Zooms so that the whole graph is in view. The key 1 does the same."],
  zoomIn: ["Closer", "You can also pinch, or hold Cmd or Ctrl and scroll."],
  zoomOut: ["Farther", "You can also pinch, or hold Cmd or Ctrl and scroll."],
  zoomReset: ["Normal size", "Goes back to 100%."],
  smallMap: ["Small map", "The whole graph. Click or drag in it to move around."],
  loopLimit: [
    "How often",
    "A way back can be taken this many times. After that, it goes on along the other lines, or ends with a note.",
  ],
  insertStep: ["Insert a step", "Puts a new step between these two. Everything below moves down."],
  removeLine: ["Remove line", "Takes the connection away. The steps stay."],
  copyStep: ["Duplicate", "Makes a copy next to it. Cmd or Ctrl with C and V works too, also between graphs."],
  removeStep: [
    "Remove step",
    "Takes the step out. If it had one step before and one after it, those are connected.",
  ],
  stepName: ["Name of the step", "Other steps can use its result by this name, in double curly brackets."],
  flow_model: [
    "Model",
    "Who does this step. Empty means the task's main model, which you choose when you start.",
  ],
  flow_helper: ["Cheaper helper", "The step's model can hand simple work to this one."],
  flow_partner: ["Takes turns with", "Models alternate after tool calls. With a ChatGPT plan, each model takes a full turn and the second reviews the first."],
  flow_judge: [
    "Judge",
    "Compares the results without knowing who made them. Best a model that does not take part.",
  ],
  flow_over: ["For each what", "Where the items come from. Every item gets a worker of its own."],
  flow_talk: [
    "Conversation",
    "Whether the step goes on with the main conversation or looks at things with fresh eyes.",
  ],
  flow_files: ["Files", "What this step may do with your project folder."],
  flow_pick: ["Who wins", "How the best result of the race is found."],
  flow_prompt: [
    "Instructions",
    "Plain words. The request and the results of the steps before are added by themselves, unless you place them with the buttons below.",
  ],
  flow_lines: ["Items", "One per line. Each gets a worker of its own."],
  flow_ways: [
    "Goes on with",
    "The steps that come next. The same lines as in the picture, so you can also pull them there.",
  ],
  flow_command: [
    "Command",
    "Runs in the project folder within the task's access. Empty means the check command of the task.",
  ],
  flow_together: [
    "Side by side",
    "How many items are worked on at the same time. Steps that change files usually do one after the other.",
  ],
  flow_team: ["A second model", "Two ways to combine models inside one step."],
  flow_tool: ["Tool", "The step uses this tool directly, without a model. That is quick and costs nothing."],
  flow_models: ["Racers", "Two to five models. Different makers bring different ideas."],
  flow_answers: ["Answers", "Each answer becomes a way out of the step, to connect as you like."],
  removeRacer: ["Remove racer", "Takes this model out of the race."],
  removeAnswer: ["Remove answer", "Takes this answer and its way out away."],

  // Tools
  searchTools: ["Search tools", "Matches names, what a tool does, and the group it belongs to."],
  toolsWork: [
    "Shown to work",
    "Tools whose last real use on this computer succeeded, by a model, by you or in a check.",
  ],
  toolsFail: [
    "Did not work",
    "Tools whose last use ended with an error. Hover over the red dot for the reason.",
  ],
  checkAll: [
    "Check all",
    "Runs every tool on a harmless sample and looks at the answer. Tools that cost money, use your screen or need something that is not set up are left out.",
  ],
  leftAlone: [
    "Not touched by Undo",
    "These files changed while the task was not running any command, and it never named them. If they belong to the request after all, they can go back as well.",
  ],
  checkTool: [
    "Check",
    "Runs this tool once on a harmless sample and compares the answer with what it has to be.",
  ],
  tryTool: [
    "Try it",
    "Use the tool yourself. It has the same limits as for a model, and you see exactly what a model would get.",
  ],
  macPermission: [
    "Allow in macOS",
    "Opens the question or the right page of the system settings. Without it, models cannot use other programs at all. You can take it back there at any time.",
  ],
  toolSwitch: ["On or off", "Whether models may use this tool at all, in every task."],
  rareTool: [
    "Looked up",
    "Models do not see it in every step. They find it by describing what they need, which keeps requests small.",
  ],
  writesFiles: [
    "Changes files",
    "It can change files in the project folder. You can undo that like every other change.",
  ],
  toolCosts: [
    "Costs",
    "What one use costs, paid from the balance of the host and counted in the task's budget.",
  ],
  linux: [
    "Linux machines",
    "Small systems that run inside this app. Commands in them see the project folder and nothing else of your computer, and in security work they reach only the scope.",
  ],
  linuxSlow: [
    "Faster Linux",
    "With this part of Windows, a machine starts in about a second. Without it, every step takes many times as long. Windows asks for an administrator to turn it on.",
  ],
  linuxEngine: [
    "Set up Linux",
    "Downloads the engine, checks it and keeps it in this app's folder. No administrator password is needed.",
  ],
  linuxChoice: [
    "Engine",
    "The built-in one needs nothing else. Choose the other if you already keep images there.",
  ],
  linuxPrepare: [
    "Set up",
    "Downloads the system and installs the chosen programs. That happens once. Afterwards each task starts with a fresh copy.",
  ],
  linuxSets: ["Programs", "Groups of programs that are installed in this system. More can be added later."],
  linuxShell: [
    "Shell command",
    "Copies a command that opens a shell in this system, to look around yourself in a terminal.",
  ],
  linuxRemove: [
    "Remove",
    "Deletes this system and its programs to free the space. Your files are not touched.",
  ],

  // Activity
  activitySearch: ["Search", "All words have to appear in the command, the task or the model."],
  activityChain: [
    "Untouched",
    "Every entry is locked to the one before it, so an entry that is changed or deleted later shows here. It cannot prove who wrote it.",
  ],
  activitySave: ["Save", "Puts this month's entries into a file, one per line."],

  // Spending
  spent: [
    "Spent",
    "Added up from every request, including failed and stopped ones. Requests on a ChatGPT plan are not billed per request and are not included.",
  ],
  cachedShare: ["Read from cache", "How much of the input the host had already read. Higher is cheaper."],
  speed: ["Speed", "Tokens written per second, including the wait for the first one."],
  rating: ["Your rating", "Share of thumbs up among your ratings."],
  swaps: [
    "Silent model changes",
    "Hosts sometimes put a different model behind the same name. The app compares what each host reports and warns you.",
  ],

  // Settings
  theme: ["Theme", "Light, dark, or whatever your computer uses."],
  maskSecrets: [
    "Hide secrets",
    "Replaces passwords, keys and tokens with placeholders before text leaves this computer. Leave it on unless it gets in the way. It prevents accidents; a dishonest model could still encode a value that it uses in a command.",
  ],
  failover: [
    "Switch hosts automatically",
    "If a host is down or out of balance, continue with the same model on another host you have a key for, at no more than one and a half times the price.",
  ],
  economy: [
    "Cheapest route",
    "NanoGPT then prefers the cheapest provider that keeps your conversation in its cache. Long tasks can cost a fraction, but it may be slower or run the model with less precision. Off is the safe choice for hard work.",
  ],
  expert: [
    "Expert",
    "A strong model that others can put one hard question to when they are stuck. You pay for single answers instead of using it for everything.",
  ],
  foldResults: [
    "Shorten old results",
    "Once a conversation gets long, old tool results keep only their start and end. That happens rarely and in one go, so the host's cache stays useful. Models can call any result back.",
  ],
  training: [
    "Training examples",
    "Keeps whole conversations with every tool call and result, as the model saw them, on this computer only. Secrets are blanked out, and nothing is sent anywhere.",
  ],
  trainingSave: [
    "Save as JSONL",
    "One example per line in the common chat format with tools, ready for most training programs.",
  ],
  trainingThinking: [
    "With the thinking",
    "Adds the model's private reasoning. Reasoning models learn from it, but some training services refuse it.",
  ],
  chatgpt: [
    "ChatGPT plan",
    "Uses GPT models through your ChatGPT subscription instead of an API key. This traffic goes straight from the Codex engine to OpenAI, so secret hiding, the budget cap and the context view do not apply to it.",
  ],
  servers: [
    "Extra tools",
    "Connects tool servers that use the open MCP standard, for example to reach GitHub, a database or a browser. They run outside the sandbox, so they ask before each use, and they are switched off in security engagements.",
  ],
  serverName: [
    "Name",
    "A short name with small letters, digits and dashes. Models see it in front of the server's tools.",
  ],
  removeServer: ["Remove", "Disconnects this tool server. You can add it again at any time."],
  serverTarget: [
    "Command or address",
    "Either the command that starts the server on this computer, or the https:// address of one that is already running. On a Mac, commands that models run can read a token in that command or in its environment. Prefer a server that reads its token from a file in ~/.config, which they cannot open.",
  ],
  dataFolder: [
    "Data folder",
    "Where tasks, keys and logs are kept. Your normal Codex folder is never touched.",
  ],
};
