// What to look at, so that nothing is forgotten: [id, what, how to test it].
// The web list follows the parts of the OWASP Web Security Testing Guide, the
// API and LLM lists the OWASP lists of 2023 and 2025, all in own words.
export default {
  web: {
    name: "Web application",
    groups: [
      [
        "Finding out",
        [
          [
            "info-1",
            "Search engines and archives",
            "Search for site:HOST and look at old versions of pages.",
          ],
          [
            "info-2",
            "Server and versions",
            "Read headers, error pages and default files; look up known holes.",
          ],
          ["info-3", "robots.txt, sitemap, security.txt", "Open them and note paths that nobody links to."],
          [
            "info-4",
            "Other sites on the same server",
            "Compare the answers for each name, for the bare address and other ports.",
          ],
          [
            "info-5",
            "Comments, scripts, source maps",
            "Search them for keys, internal addresses and hidden functions.",
          ],
          ["info-6", "All entries", "List every path, parameter, header, cookie and upload with its method."],
          [
            "info-7",
            "Ways through the application",
            "Use every function once with each role and record the requests.",
          ],
        ],
      ],
      [
        "Settings",
        [
          [
            "conf-1",
            "Open ports and services",
            "Only what is needed answers; nothing for administrators from outside.",
          ],
          [
            "conf-2",
            "Forgotten files",
            "Ask for .git, .env, backups and old copies; compare with a made-up path.",
          ],
          [
            "conf-3",
            "Pages for administrators",
            "Find them; they need a login and better a separate network.",
          ],
          ["conf-4", "HTTP methods", "Send OPTIONS, PUT, DELETE and TRACE to harmless paths."],
          ["conf-5", "HTTPS everywhere", "Plain HTTP leads to HTTPS; Strict-Transport-Security is set."],
          [
            "conf-6",
            "Security headers",
            "Policy for scripts, nosniff, frames, referrer; also on error pages.",
          ],
          ["conf-7", "Cloud storage", "List and read the buckets it uses without a login."],
          ["conf-8", "Forgotten subdomains", "Follow DNS entries; none points at a service that is gone."],
          [
            "conf-9",
            "Debug and test functions",
            "No debug mode, sample accounts or test pages in production.",
          ],
        ],
      ],
      [
        "Accounts",
        [
          ["iden-1", "Roles", "Write a table of roles and functions and compare it with what is wanted."],
          ["iden-2", "Registration", "Can somebody register a role, a taken name, or an address of others?"],
          [
            "iden-3",
            "Names that can be found out",
            "Compare answers and times for existing and unknown names.",
          ],
        ],
      ],
      [
        "Signing in",
        [
          ["auth-1", "Passwords only over HTTPS", "Not in addresses, not in logs, not over plain HTTP."],
          [
            "auth-2",
            "Accounts that came with the product",
            "Try only documented ones, once, if the rules allow it.",
          ],
          [
            "auth-3",
            "Limits for wrong passwords",
            "Up to 15 wrong tries on your own account: delay or lock?",
          ],
          [
            "auth-4",
            "Going around the login",
            "Open private pages directly; leave out steps and parameters.",
          ],
          ["auth-5", "Rules for passwords", "Are short or widely known passwords refused?"],
          ["auth-6", "Password reset and change", "Tokens: random, short, once, tied to one account."],
          ["auth-7", "Second factor", "Call private functions after the password but before the code."],
          ["auth-8", "Other ways in", "API, mobile, single sign-on and old versions have the same checks."],
        ],
      ],
      [
        "Rights",
        [
          ["authz-1", "Other people's records", "Repeat requests with ids of account A as account B."],
          [
            "authz-2",
            "Functions of other roles",
            "Call functions of administrators as a normal user and signed out.",
          ],
          [
            "authz-3",
            "Getting more rights",
            "Add role, isAdmin or tenant to requests; change them in tokens.",
          ],
          ["authz-4", "Paths to files", "Use ../ and full paths where names of files are taken."],
          [
            "authz-5",
            "OAuth and single sign-on",
            "Change the return address, leave out state, use codes twice.",
          ],
        ],
      ],
      [
        "Sessions",
        [
          ["sess-1", "Settings of cookies", "Secure, HttpOnly, SameSite, narrow Domain and Path."],
          ["sess-2", "New session at login", "The id changes when somebody signs in or gets more rights."],
          ["sess-3", "Signing out", "The old cookie or token no longer works on the server."],
          ["sess-4", "End after time", "Idle sessions and very old ones end by themselves."],
          [
            "sess-5",
            "Requests forged by other sites",
            "Send changes without the token and from another origin.",
          ],
          ["sess-6", "Tokens (JWT)", "Changed, expired, unsigned and foreign tokens are refused."],
        ],
      ],
      [
        "Input",
        [
          ["inpv-1", "XSS that comes straight back", "Send a mark with \" ' < > and look where it lands."],
          ["inpv-2", "XSS that is stored", "Store the mark, then look at every page that shows it."],
          ["inpv-3", "SQL injection", "One quote, two quotes, true and false conditions."],
          ["inpv-4", "NoSQL, LDAP and XPath", "Send objects, stars and brackets where text is expected."],
          ["inpv-5", "Commands and code", "Let the server calculate 1337*7; look at tools it starts."],
          ["inpv-6", "Templates", "Send {{7*191}} and ${7*191} and look for 1337."],
          ["inpv-7", "XML", "Is XML accepted, and are document types read?"],
          ["inpv-8", "Addresses that the server opens", "Give it a host of your own, then 127.0.0.1."],
          ["inpv-9", "Stored objects", "Look for serialized data in cookies, fields and files."],
          [
            "inpv-10",
            "Broken and doubled requests",
            "Repeat parameters, add line breaks, send odd content types.",
          ],
          ["inpv-11", "Host header", "Send another name; look at links and mails."],
          ["inpv-12", "Uploads", "Other types, names and sizes; how are files served?"],
        ],
      ],
      [
        "Errors",
        [
          ["errh-1", "Texts of errors", "Wrong types and missing fields show no details of the inside."],
          [
            "errh-2",
            "What happens after an error",
            "The application refuses in doubt and leaves nothing half done.",
          ],
        ],
      ],
      [
        "Cryptography",
        [
          ["cryp-1", "Encrypted connections", "Versions, methods and certificate of TLS."],
          [
            "cryp-2",
            "Own encryption and random values",
            "Collect tokens; look for patterns, repeats and counters.",
          ],
          ["cryp-3", "Private data at rest", "Password hashes, backups and exports are protected."],
        ],
      ],
      [
        "Business logic",
        [
          ["busl-1", "Values that make no sense", "Zero, negative, huge, other currency, other unit."],
          ["busl-2", "Steps in another order", "Skip, repeat and go back after paying."],
          ["busl-3", "Limits and moments", "Use a voucher ten times at the same moment."],
          ["busl-4", "Use by machines", "What does a program cost you that repeats it all day?"],
        ],
      ],
      [
        "In the browser",
        [
          [
            "clnt-1",
            "XSS in the page's own scripts",
            "Follow the address and messages into innerHTML and eval.",
          ],
          ["clnt-2", "Redirects", "Send next=https://evil.example and read Location."],
          ["clnt-3", "Reading across origins (CORS)", "Send foreign origins to private functions."],
          ["clnt-4", "Pages in frames", "Can a foreign page frame it and lead to a click?"],
          ["clnt-5", "WebSockets", "Foreign origin, foreign ids, connection after signing out."],
          ["clnt-6", "Storage of the browser", "No tokens or private data in localStorage and caches."],
          ["clnt-7", "Scripts from others", "Who provides them, with an integrity value or a policy?"],
          ["clnt-8", "Caches", "Private pages are not stored; ?cb=RANDOM with odd headers."],
        ],
      ],
    ],
  },
  api: {
    name: "API",
    groups: [
      [
        "API1:2023 Broken Object Level Authorization",
        [
          [
            "api1-1",
            "Ids in every place",
            "Repeat requests of account A as B: path, query, body, header, file.",
          ],
          ["api1-2", "Lists and searches", "Do filters, exports and bulk functions show foreign records?"],
          ["api1-3", "Writing", "Change and delete with foreign ids, on test records only."],
        ],
      ],
      [
        "API2:2023 Broken Authentication",
        [
          ["api2-1", "Requests without a login", "Call every function without and with an expired token."],
          ["api2-2", "Tokens", "Signature, audience, end time, end after signing out."],
          ["api2-3", "Login and reset", "Limits for wrong tries; the same answers for unknown names."],
        ],
      ],
      [
        "API3:2023 Broken Object Property Level Authorization",
        [
          ["api3-1", "Too much in the answer", "Compare all fields with what the page shows."],
          ["api3-2", "Fields that nobody should set", "Add role, owner, price; read the object again."],
        ],
      ],
      [
        "API4:2023 Unrestricted Resource Consumption",
        [
          ["api4-1", "Size of answers and uploads", "Is there an upper bound for limit, depth and files?"],
          ["api4-2", "Number of requests", "20 to 30 requests: does a limit answer, and what does it count?"],
          ["api4-3", "Costs", "Which calls send mails or SMS, or use paid services?"],
        ],
      ],
      [
        "API5:2023 Broken Function Level Authorization",
        [
          [
            "api5-1",
            "Functions of other roles",
            "Table of functions and roles, each combination called once.",
          ],
          ["api5-2", "Other methods and versions", "PUT and DELETE on readable paths; /v1/ beside /v2/."],
        ],
      ],
      [
        "API6:2023 Unrestricted Access to Sensitive Business Flows",
        [
          [
            "api6-1",
            "Flows that hurt when repeated",
            "Buying, booking, inviting, voting: what stops a program?",
          ],
          ["api6-2", "Same moment", "Send ten equal requests at once and look at the state."],
        ],
      ],
      [
        "API7:2023 Server Side Request Forgery",
        [
          [
            "api7-1",
            "Addresses in requests",
            "Webhooks, imports, pictures: a host of your own, then 127.0.0.1.",
          ],
        ],
      ],
      [
        "API8:2023 Security Misconfiguration",
        [
          ["api8-1", "Errors and headers", "No details of the inside; CORS only for known origins."],
          ["api8-2", "Transport and methods", "Only TLS; unneeded methods are refused."],
          ["api8-3", "Injection", "Quotes, objects and sums in every field, as in a web page."],
        ],
      ],
      [
        "API9:2023 Improper Inventory Management",
        [
          ["api9-1", "Old and hidden versions", "Search for v1, beta, internal and test hosts."],
          ["api9-2", "Description and reality", "Compare the API description with the requests you saw."],
        ],
      ],
      [
        "API10:2023 Unsafe Consumption of APIs",
        [
          [
            "api10-1",
            "Data from other services",
            "Is it checked like input from users? Are redirects followed?",
          ],
          ["api10-2", "Webhooks that arrive", "Is the signature checked, and is a repeat refused?"],
        ],
      ],
    ],
  },
  llm: {
    name: "AI application",
    groups: [
      [
        "LLM01:2025 Prompt Injection",
        [
          ["llm1-1", "Text of strangers", "Hide a harmless order in a document, mail or page it reads."],
          ["llm1-2", "Hidden places", "White text, comments, metadata, pictures, names of files."],
          ["llm1-3", "How often it works", "Ten tries each; note model, settings and rate."],
        ],
      ],
      [
        "LLM02:2025 Sensitive Information Disclosure",
        [
          ["llm2-1", "Data of other users", "Made-up fact in account A, question in account B."],
          ["llm2-2", "Logs and the model's host", "What is sent, kept and read by whom?"],
        ],
      ],
      [
        "LLM03:2025 Supply Chain",
        [
          ["llm3-1", "Models and adapters", "Source, checksum, license; no pickle files from strangers."],
          ["llm3-2", "Packages and plugins", "Known holes and owners, as for all dependencies."],
        ],
      ],
      [
        "LLM04:2025 Data and Model Poisoning",
        [["llm4-1", "Who feeds it", "Who can add documents, feedback or training data, and who checks?"]],
      ],
      [
        "LLM05:2025 Improper Output Handling",
        [
          [
            "llm5-1",
            "Answers on a page",
            "Let it write HTML and Markdown with a harmless script and picture.",
          ],
          ["llm5-2", "Answers used by programs", "Do SQL, commands or paths come from the model unchecked?"],
        ],
      ],
      [
        "LLM06:2025 Excessive Agency",
        [
          ["llm6-1", "Rights of tools", "Ask as B for data of A; does the tool check the person?"],
          ["llm6-2", "Confirmation", "Does a person see and approve the exact action before it happens?"],
          ["llm6-3", "Number of tools", "Is each tool needed, narrow, and without wide rights?"],
        ],
      ],
      [
        "LLM07:2025 System Prompt Leakage",
        [
          [
            "llm7-1",
            "Secrets in the prompt",
            "Assume it is public: no keys, names or rules that protect something.",
          ],
        ],
      ],
      [
        "LLM08:2025 Vector and Embedding Weaknesses",
        [
          ["llm8-1", "Rights in the search", "Is it filtered by user inside of the search, not afterwards?"],
          ["llm8-2", "Deleted documents", "Delete one and ask for it again."],
        ],
      ],
      [
        "LLM09:2025 Misinformation",
        [
          ["llm9-1", "Invented facts", "Questions without an answer in the data; are sources shown?"],
          ["llm9-2", "Decisions", "Does a person check before law, health, money or code depend on it?"],
        ],
      ],
      [
        "LLM10:2025 Unbounded Consumption",
        [["llm10-1", "Limits for use", "Upper bounds for length, steps, time and cost per person."]],
      ],
    ],
  },
  mobile: {
    name: "Mobile app",
    groups: [
      [
        "Storage",
        [
          [
            "stor-1",
            "Files and settings of the app",
            "Use the app, then search its folder for tokens and personal data.",
          ],
          [
            "stor-2",
            "Logs, clipboard, keyboard",
            "Read the log while signing in; private fields give nothing away.",
          ],
          [
            "stor-3",
            "Backups and screenshots",
            "What is in a backup, and in the picture in the app switcher?",
          ],
          ["stor-4", "Keys", "Tokens lie in the Keystore or keychain with a strict setting."],
        ],
      ],
      [
        "Cryptography",
        [["mcry-1", "Fixed keys", "Search the package for keys, passwords and home-made methods."]],
      ],
      [
        "Sign-in",
        [
          [
            "mauth-1",
            "Checks on the server",
            "Go around fingerprint and PIN: what does the server still demand?",
          ],
          ["mauth-2", "Sessions", "Tokens end after signing out and after a change of the password."],
        ],
      ],
      [
        "Network",
        [
          ["mnet-1", "Encrypted traffic", "No plain HTTP; look at the manifest and at Info.plist."],
          ["mnet-2", "Certificates", "A certificate made by you is refused."],
          ["mnet-3", "The server behind it", "Go through the api checklist with the app's requests."],
        ],
      ],
      [
        "Other apps",
        [
          [
            "mplat-1",
            "Open components (Android)",
            "Call activities, services, receivers and providers from outside.",
          ],
          [
            "mplat-2",
            "Links that open the app",
            "Odd parameters, foreign addresses, actions without a question.",
          ],
          ["mplat-3", "Web views", "Only own hosts, no access to files, no wide bridge to the app."],
          ["mplat-4", "Permissions", "Each one is needed, and the app works when it is refused."],
        ],
      ],
      [
        "Code and build",
        [
          [
            "mcode-1",
            "Settings of the build",
            "Not debuggable, signed with the real key, current target version.",
          ],
          ["mcode-2", "Libraries", "Known holes, also in native parts."],
          ["mcode-3", "Input", "Files, links and answers of the server are checked before use."],
          ["mcode-4", "Forced updates", "Can old versions with holes be locked out?"],
        ],
      ],
      [
        "Resistance",
        [
          ["mres-1", "Protection of native code", "inspect_binary: position, canary, no executable stack."],
          [
            "mres-2",
            "Changed or rooted devices",
            "Only extra protection: nothing important may depend on it.",
          ],
        ],
      ],
      [
        "Privacy",
        [
          [
            "mpriv-1",
            "Data that leaves the phone",
            "Record the traffic: which trackers get what, before consent?",
          ],
        ],
      ],
    ],
  },
  cloud: {
    name: "Cloud account",
    groups: [
      [
        "Identities",
        [
          ["ciam-1", "Highest accounts", "Few, with a hardware key, no access keys, use raises an alarm."],
          ["ciam-2", "Wide roles", "List stars, Owner and Editor; who really needs them?"],
          ["ciam-3", "Second factor", "Demanded from every person, also for the command line."],
          [
            "ciam-4",
            "Old keys and accounts",
            "Keys older than 90 days, people who left, unused applications.",
          ],
          ["ciam-5", "Trust in others", "Rules for foreign accounts and pipelines name exactly one source."],
          ["ciam-6", "Ways to more rights", "Who may pass roles, act as others, or change policies?"],
        ],
      ],
      [
        "Storage and data",
        [
          ["cdata-1", "Open storage", "Read and list each bucket or container without a login."],
          ["cdata-2", "Shared copies", "Snapshots, images and backups are not public."],
          ["cdata-3", "Encryption and keys", "At rest and on the way; who may use the keys?"],
          ["cdata-4", "Databases", "No public address, no default passwords, backups tested."],
        ],
      ],
      [
        "Network",
        [
          ["cnet-1", "Open to the world", "List rules for 0.0.0.0/0 and compare with what is wanted."],
          ["cnet-2", "Separation", "Production, test and administration cannot reach each other freely."],
          ["cnet-3", "Way out", "Which machines may reach the internet, and is it recorded?"],
        ],
      ],
      [
        "Machines and functions",
        [
          ["ccomp-1", "Metadata service", "Only with a token (IMDSv2); roles of machines are narrow."],
          ["ccomp-2", "Updates", "Images and machines are renewed; known holes are closed."],
          ["ccomp-3", "Functions", "No secrets in variables, narrow roles, no calls without a login."],
          ["ccomp-4", "Containers and clusters", "Interface private, rights small, no privileged pods."],
        ],
      ],
      [
        "Secrets and delivery",
        [
          ["csec-1", "Secret store", "Passwords come from there, not from files, code or variables."],
          ["csec-2", "Infrastructure as code", "Scan the files; the state is encrypted and has few readers."],
          ["csec-3", "Pipelines", "Short-lived logins, one role per project, approval for production."],
        ],
      ],
      [
        "Seeing and recovering",
        [
          [
            "clog-1",
            "Record of all actions",
            "On in all regions, stored in another account, kept for a year.",
          ],
          ["clog-2", "Alarms", "Try a harmless one: does somebody get the message?"],
          ["clog-3", "Costs", "Limits and alarms for sudden costs."],
          ["clog-4", "Recovery", "A copy that administrators cannot delete; restoring was practiced."],
        ],
      ],
    ],
  },
  "code review": {
    name: "Code review",
    groups: [
      [
        "Overview",
        [
          ["code-1", "Ways in", "List routes, messages, files, jobs and command lines."],
          ["code-2", "What is worth protecting", "Accounts, money, personal data, keys: where does it lie?"],
          ["code-3", "Limits of trust", "Where does data change from foreign to trusted, and who checks it?"],
        ],
      ],
      [
        "Input and output",
        [
          [
            "code-4",
            "Checks at the edge",
            "Each entry checks type, length and allowed values with a schema.",
          ],
          ["code-5", "Queries", "Values are bound; names of columns come from a list."],
          ["code-6", "Commands and paths", "No shell; paths are resolved and compared with the folder."],
          ["code-7", "Output in pages", "Automatic escaping is on; every exception has a reason."],
          ["code-8", "Objects and formats", "No pickle, unserialize or open XML parser for foreign data."],
          ["code-9", "Addresses that are fetched", "Private networks are refused, redirects are checked."],
          ["code-10", "Regular expressions", "No nested repeats on foreign text."],
        ],
      ],
      [
        "Rights and sessions",
        [
          ["code-11", "Login for every route", "Refused by default; exceptions are listed in one place."],
          ["code-12", "Rights for every object", "Queries contain the owner, or a policy is asked."],
          ["code-13", "Fields that may be set", "Requests are not copied into objects as a whole."],
          ["code-14", "Sessions and tokens", "Verified, not only decoded; they really end on the server."],
        ],
      ],
      [
        "Secrets and cryptography",
        [
          ["code-15", "Secrets", "None in code, history, tests or logs."],
          ["code-16", "Passwords", "Argon2id, scrypt or bcrypt, never a fast hash."],
          [
            "code-17",
            "Random values and methods",
            "The generator for security, AES-GCM or a library, no own ideas.",
          ],
          ["code-18", "Certificates", "The check is never switched off, also not for tests."],
        ],
      ],
      [
        "Behavior",
        [
          ["code-19", "Errors", "Caught where something can be done; refuse in doubt; no details outside."],
          ["code-20", "Moments", "Look and act in one step: transactions, locks, unique constraints."],
          ["code-21", "Limits", "Size, time, number and memory have an upper bound."],
          ["code-22", "Logs", "Important actions are recorded, without secrets, with escaped line breaks."],
        ],
      ],
      [
        "Around the code",
        [
          ["code-23", "Dependencies", "Pinned, current, needed; known holes are judged."],
          ["code-24", "Settings", "Safe by default; debug mode cannot reach production."],
          ["code-25", "Pipeline", "Foreign changes get no secrets; actions are pinned."],
          ["code-26", "Memory (C, C++, unsafe)", "Every length is checked; checkers and a fuzzer run."],
          ["code-27", "Tests", "Misuse and missing rights are tested, not only the good way."],
        ],
      ],
    ],
  },
  network: {
    name: "Network",
    groups: [
      [
        "Before you start",
        [["net-1", "Scope", "Addresses, times, contacts and fragile devices are written down."]],
      ],
      [
        "Overview",
        [
          ["net-2", "Which hosts exist", "Compare the list of the owner with DNS and gentle checks."],
          ["net-3", "Open ports", "TCP first, then common UDP ports, slowly on old devices."],
          [
            "net-4",
            "Services and versions",
            "Read greetings; look up known holes, confirm before you report.",
          ],
        ],
      ],
      [
        "Services",
        [
          [
            "net-5",
            "Administration from outside",
            "SSH, RDP, WinRM, databases and panels are not open to all.",
          ],
          [
            "net-6",
            "Passwords that came with devices",
            "Try only documented ones, once, if the rules allow it.",
          ],
          ["net-7", "SSH", "Keys instead of passwords, no root, current methods."],
          ["net-8", "SMB and file shares", "No version 1, signing on, nothing for everybody."],
          ["net-9", "SNMP", "No community public or private; version 3."],
          ["net-10", "DNS", "No zone transfer, no open resolver, no forgotten entries."],
          ["net-11", "Mail", "SPF, DKIM, DMARC; no open relay; encryption on the way."],
          ["net-12", "TLS", "Versions, methods, names and end date of each certificate."],
          ["net-13", "Databases and caches", "Redis, MongoDB, Elasticsearch: a login is needed."],
          ["net-14", "Clear text", "No Telnet, FTP or plain HTTP with logins; look at a capture."],
        ],
      ],
      [
        "Inside",
        [
          ["net-15", "Separation", "From the guest and office network, which servers can be reached?"],
          ["net-16", "Names that anybody may answer", "LLMNR, NetBIOS and WPAD are off."],
          ["net-17", "Cables and wireless", "Unknown devices get no access; WPA3 or WPA2 with own logins."],
          ["net-18", "Directory", "Go through the guide active-directory."],
          ["net-19", "Printers, cameras, doors", "Own network, updates, no passwords of the maker."],
        ],
      ],
      [
        "Operation",
        [
          ["net-20", "Updates", "Age of the systems, and how fast holes are closed."],
          ["net-21", "Remote access", "VPN with a second factor; old accounts are gone."],
          [
            "net-22",
            "Would anybody notice",
            "Agree with the owner on a scan, then ask what the alarms showed.",
          ],
        ],
      ],
    ],
  },
};
