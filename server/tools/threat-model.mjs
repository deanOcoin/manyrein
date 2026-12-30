// Questions for a threat model, by the six STRIDE categories and by the kind of system. The
// model answers them itself; nothing here knows the system.
const STRIDE = [
  [
    "S",
    "Spoofing: somebody pretends to be somebody else",
    [
      "Who can talk to each part, and how does it know who that is?",
      "Can a login, key or address be copied, guessed or replayed?",
      "How do the parts of the system know each other?",
    ],
  ],
  [
    "T",
    "Tampering: somebody changes data, code or settings",
    [
      "Which data crosses a border, and who would notice a change?",
      "Who can change code, images, settings and updates on their way to production?",
      "Which values from outside does the system simply believe?",
    ],
  ],
  [
    "R",
    "Repudiation: nobody can show who did it",
    [
      "Which actions must be provable later, and are they recorded with person, time and result?",
      "Who can change or delete these records?",
      "Do people share accounts?",
    ],
  ],
  [
    "I",
    "Information disclosure: data reaches the wrong people",
    [
      "Which data would hurt most if it were public, and where are all its copies?",
      "What do errors, logs, backups, exports and test systems reveal?",
      "What is readable on the way, and by whom at rest?",
    ],
  ],
  [
    "D",
    "Denial of service: it stops working or becomes too expensive",
    [
      "Which single part stops everything when it fails?",
      "What costs little to ask and much to answer?",
      "How is it restored, how long does that take, and when was it practiced?",
    ],
  ],
  [
    "E",
    "Elevation of privilege: somebody gets more rights than intended",
    [
      "Where are rights checked, and what happens if one check is missing?",
      "Which part has more rights than it needs?",
      "If one part is taken over, what can be reached from there?",
    ],
  ],
];

// [name, regex that recognizes it in a description, questions for each kind of threat]
const SYSTEMS = [
  [
    "web application",
    /\b(?:web|website|site|shop|store|portal|browser|front-?end|spa|cms|saas|dashboard|blog|forum|page)s?\b/i,
    {
      S: [
        "Can a session be stolen, fixed beforehand, or outlive the sign-out?",
        "Can another site make a visitor's browser act here (CSRF)?",
      ],
      T: ["Can input become part of a page, a query, a template or a command?"],
      I: [
        "Can one customer reach records or files of another by changing an id?",
        "Do caches keep private pages?",
      ],
      D: ["Do searches, uploads and exports have limits?"],
      E: ["Can a normal user call functions of administrators, or set their own role?"],
    },
  ],
  [
    "API",
    /\b(?:api|rest|graphql|grpc|micro-?services?|back-?end|endpoints?|webhooks?|server)\b/i,
    {
      S: ["Are tokens checked for signature, audience and end, by every service?"],
      T: [
        "Can a request set fields that nobody should set?",
        "Is the signature of incoming webhooks checked, and is a repeat refused?",
      ],
      I: ["Do answers hold more fields than the client needs?"],
      D: ["Is there an upper bound for page size, depth and number of requests?"],
      E: ["Are old versions and internal functions reachable with weaker checks?"],
    },
  ],
  [
    "mobile app",
    /\b(?:mobile|android|ios|iphone|ipad|apk|smartphone|app store|play store)\b/i,
    {
      S: ["Can another app take over links that belong to this one?"],
      T: ["What happens if somebody runs a changed version of the app?"],
      I: [
        "What lies on the phone unprotected, in logs, backups and screenshots?",
        "Which secrets are inside of the package?",
      ],
      D: ["Does the app work without a network, and with an old version?"],
      E: ["Which components can other apps call?"],
    },
  ],
  [
    "desktop program",
    /\b(?:desktop|electron|windows app|mac app|client software|installer|tauri|thick client)\b/i,
    {
      S: ["Can another program on the computer talk to it as if it were the user?"],
      T: ["Are updates signed and checked?", "Can a normal user change files that run with more rights?"],
      I: ["Where does it store passwords and tokens?"],
      E: ["Can content from the internet reach functions of the computer?"],
    },
  ],
  [
    "cloud environment",
    /\b(?:cloud|aws|azure|gcp|kubernetes|k8s|serverless|lambda|s3|docker|containers?|terraform|cluster)\b/i,
    {
      S: ["Which machine or pipeline identity could an attacker use after one hole?"],
      T: ["Who can change the infrastructure, and does a second person look?"],
      R: ["Are all actions recorded in an account that administrators cannot clean?"],
      I: ["Which storage, snapshot or database is open to the world?"],
      D: ["What limits sudden costs, and is there a copy that nobody can delete?"],
      E: ["Which roles can give themselves more rights?"],
    },
  ],
  [
    "AI application",
    /\b(?:ai|llm|gpt|chatbot|assistant|agents?|language model|rag|machine learning|copilot|mcp)\b/i,
    {
      S: ["Does each tool know for which person the model is asking?"],
      T: [
        "Which texts of strangers does the model read, and what could an order hidden in them cause?",
        "Who can add to its documents, memory or training data?",
      ],
      R: ["Can you see later which text led to which action?"],
      I: [
        "Can private data leave through links, pictures or tools in an answer?",
        "Is the search filtered by the rights of the person?",
      ],
      D: ["Is there a limit for steps, time and cost?"],
      E: ["Which actions happen without a person who confirms them?"],
    },
  ],
  [
    "device or IoT",
    /\b(?:iot|devices?|firmware|embedded|sensors?|smart home|camera|router|gateway|bluetooth|industrial|plc|vehicle|drone)\b/i,
    {
      S: ["Does every device have its own key, or do all share one?"],
      T: [
        "Is the firmware signed, and is the signature checked at every start?",
        "What can somebody do who holds the device in the hand?",
      ],
      I: ["What can be read from its memory and its ports?"],
      D: ["What does it do when the network or the maker's server is gone?"],
      E: ["Does taking over one device open the way to all others?", "For how many years are there updates?"],
    },
  ],
  [
    "payments",
    /\b(?:pay(?:s|ing|ments?)?|paid|checkout|billing|bank|wallets?|invoices?|credit card|subscription|money|crypto|vouchers?|refunds?)\b/i,
    {
      T: ["Who calculates prices, discounts and totals, and can the browser change them?"],
      R: ["Can every movement of money be traced to a person and a reason?"],
      D: ["What happens to an order when the payment service answers late or twice?"],
      E: ["Can somebody approve their own refund or invoice?"],
    },
  ],
  [
    "several customers in one system",
    /\b(?:multi-?tenant|tenants?|b2b|customers?|organi[sz]ations?|workspaces?|clients)\b/i,
    {
      S: ["Can the login service of one customer sign in people of another?"],
      I: ["Is the customer part of every query, cache key, file path and search index?"],
      D: ["Can one customer use up what all others need?"],
      E: ["What can your own support staff see and do, and who checks that?"],
    },
  ],
];

/** Returns a list of questions for the described system, and what to do with the answers. */
export function threatQuestions(system) {
  const kinds = SYSTEMS.filter(([, pattern]) => pattern.test(system));
  return [
    `Threat model for: ${system}`,
    kinds.length
      ? `Understood as: ${kinds.map(([name]) => name).join(", ")}. If a part is missing here, call this again with a fuller description.`
      : "The description names no kind of system that this tool knows, so these are the general questions. Name the parts (web, API, mobile, desktop, cloud, AI, devices, payments) to get more.",
    `Do this yourself, from what you know and can read, and mark guesses as guesses:
1. Picture. List what is worth protecting, who uses it and who might attack it, the parts and what flows between them, all ways in, and each border where data goes from less to more trusted.
2. Questions. Answer the ones below for each border. Leave out what does not apply and say why.
3. Table. For every real threat: number, kind, where, how it would happen, what protects against it today, likelihood 1 to 3, damage 1 to 3, what to do.
4. Order. Multiply likelihood and damage. For the highest five, name the smallest change that helps most.
5. Checks. Turn each of these into one test that shows whether the protection works.`,
    ...STRIDE.map(
      ([letter, title, questions]) =>
        `${title}\n${[...questions, ...kinds.flatMap(([, , own]) => own[letter] ?? [])].map((question) => `- ${question}`).join("\n")}`,
    ),
    "Do not forget what lies outside of the code: people who can be fooled, suppliers, lost devices, and mistakes by administrators.",
  ].join("\n\n");
}

// The same questions work offline on both systems.
export default {
  id: "plan_threats",
  name: "Plan against threats",
  about:
    "Asks the right questions about a system you describe, so that weak points are found on paper before anybody writes or attacks code.",
  description:
    "Get the questions of a threat model (STRIDE) for a described system: web application, API, mobile app, desktop program, cloud, AI agent, device, payments, several customers. You answer them yourself and end with a ranked table. Good before building something new or at the start of a review.",
  input: {
    system: { type: "string", description: "What it does, its parts, who uses it, which data it holds" },
  },
  required: ["system"],
  reach: "none",
  rare: true,
  sample: { system: "A web shop with a REST API, a mobile app and card payments" },
  expect:
    /Understood as: web application, API, mobile app, payments[\s\S]*Spoofing[\s\S]*Elevation of privilege/,
  run: ({ system }) => threatQuestions(String(system).replace(/\s+/g, " ").trim().slice(0, 1500)),
};
