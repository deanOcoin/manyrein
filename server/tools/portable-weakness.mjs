// Names, explanations and fixes from the copy that ships with the app.
import { readWeakness } from "../cwe.mjs";
import { No } from "../reach.mjs";
import { oneLine } from "./code.mjs";

// Number, other names (also retired numbers), what goes wrong, how to fix it.
const EXPLAINED = [
  [
    79,
    "xss cross site scripting",
    "Text from a user becomes part of a page as code, so an attacker's script runs in other people's browsers with their session.",
    "Escape on output for the place it lands in (HTML, attribute, script, URL), use a template engine that does so by itself, and add a Content-Security-Policy.",
  ],
  [
    89,
    "sqli sql injection",
    "Input is glued into a database query and changes what the query does: read, change or delete everything.",
    "Use prepared statements with parameters everywhere. Names of tables and columns cannot be parameters, so pick them from a fixed list.",
  ],
  [
    78,
    "os command injection shell",
    "Input ends up in a shell command, so an attacker can add commands of their own.",
    "Call programs without a shell and pass arguments as a list. Better still, use a library instead of a program.",
  ],
  [
    77,
    "command injection",
    "Input changes a command for some interpreter, not only the system's shell.",
    "Keep the command fixed, and pass values only through an interface that separates them from the command.",
  ],
  [
    94,
    "code injection eval",
    "Input is run as program code, for example with eval.",
    "Do not evaluate input. Parse it with a parser for data, and map wishes of users to a fixed list of actions.",
  ],
  [
    1336,
    "ssti template injection",
    "Input becomes part of a template instead of a value in it, which often leads to running code on the server.",
    "Keep templates fixed, hand over input only as values, and use an engine with a sandbox if users must write templates.",
  ],
  [
    943,
    "nosql injection mongodb",
    "Input changes a database query of a document store, for example by sending an object with $ne where a text was expected.",
    "Check types strictly (only text where text belongs) and build queries from checked values.",
  ],
  [
    90,
    "ldap injection",
    "Input changes a search in a directory, which can get around a login.",
    "Escape input for LDAP filters with the library's function, and allow only expected characters.",
  ],
  [
    91,
    "xml injection xpath",
    "Input adds elements to XML or changes an XPath query.",
    "Build XML with a library, use queries with variables, and check input against a fixed form.",
  ],
  [
    113,
    "crlf injection response splitting header",
    "Line breaks in input let an attacker add headers, or a whole second answer.",
    "Reject line breaks in values for headers. Current frameworks do that when their own functions are used.",
  ],
  [
    22,
    "path traversal directory lfi",
    "Input such as ../../ leads a file access out of its folder.",
    "Do not use input as a path. If it must be, resolve the full path including links and check that it still lies inside the folder.",
  ],
  [
    59,
    "symlink link following",
    "The program follows a link that an attacker placed and works on another file.",
    "Open without following links, check what was really opened, and keep temporary files in a private folder.",
  ],
  [
    434,
    "file upload webshell unrestricted",
    "Uploaded files are accepted without limits, so a script can be stored and then run.",
    "Allow only needed types, check the content and not the name, store under a new name outside the web folder, and never run anything there.",
  ],
  [
    98,
    "remote file inclusion rfi php",
    "Input decides which file a PHP program loads as code.",
    "Choose from a fixed list of files, and keep allow_url_include switched off.",
  ],
  [
    352,
    "csrf cross site request forgery",
    "Another website makes a visitor's browser send a request, and the server accepts it because the login cookie comes along.",
    "Use tokens against it (most frameworks have them), SameSite cookies, and never change anything on GET.",
  ],
  [
    918,
    "ssrf server side request forgery",
    "The server fetches an address that a user chose, and so reaches internal systems or the cloud's metadata.",
    "Allow only known hosts, check the resolved address and every redirect, and block internal networks at the firewall.",
  ],
  [
    601,
    "open redirect",
    "The site sends visitors to any address in a parameter, which makes phishing look real and can leak login codes.",
    "Redirect only to paths of the own site or to a fixed list.",
  ],
  [
    611,
    "xxe xml external entity",
    "An XML parser loads files or addresses that the document names.",
    "Switch off external entities and document types in the parser.",
  ],
  [
    502,
    "deserialization unserialize pickle",
    "Untrusted data is turned back into objects, which can run code on the way.",
    "Use plain data formats such as JSON with a schema. If objects are unavoidable, sign them and allow only listed classes.",
  ],
  [
    1321,
    "prototype pollution javascript",
    "Keys such as __proto__ in input change the base of all objects in a JavaScript program.",
    "Reject such keys, use Map or objects without a prototype, and update the merge library.",
  ],
  [
    915,
    "mass assignment autobinding",
    "All fields of a request are copied into a record, also ones a user must not set, such as the role.",
    "List the fields that may be set, and set everything sensitive on the server.",
  ],
  [
    287,
    "improper authentication login bypass",
    "The program does not prove properly who somebody is.",
    "Use a proven login library, check every step on the server, and add a second factor.",
  ],
  [
    306,
    "missing authentication",
    "An important function works without any login.",
    "Demand a login by default, and list the few exceptions.",
  ],
  [
    307,
    "brute force rate limit password guessing",
    "Passwords or codes can be tried without a limit.",
    "Slow down and limit attempts per account and per address, and offer a second factor.",
  ],
  [
    798,
    "hard coded password credentials",
    "A password or key is written into the program, and everybody who has the code has it.",
    "Move it to a secret store or the environment, and replace the exposed one, because history keeps it.",
  ],
  [
    384,
    "session fixation",
    "A session id from before the login stays valid after it, so somebody who planted it is logged in too.",
    "Give out a new session id at every login.",
  ],
  [
    1464,
    "session expiration logout timeout 613",
    "Sessions or tokens stay valid too long, also after logout or a new password.",
    "Limit their life, and end them on the server at logout and when the password changes.",
  ],
  [
    862,
    "missing authorization access control",
    "Nobody checks whether this user may do that.",
    "Check the right on the server for every request, and refuse by default.",
  ],
  [
    863,
    "incorrect authorization privilege",
    "There is a check for rights, but it can be got around or asks the wrong question.",
    "Put the check in one place, base it on the user of the session, and test it with every role.",
  ],
  [
    639,
    "idor insecure direct object reference bola",
    "Changing an id in a request shows or changes data of somebody else.",
    "Check for every record whether it belongs to the user. Ids that are hard to guess help, but do not replace that.",
  ],
  [
    269,
    "privilege escalation management",
    "Users can get more rights than they should have.",
    "Give the least rights that work, and check changes of roles separately.",
  ],
  [
    732,
    "file permissions world writable",
    "Files or resources can be read or changed by more people than needed.",
    "Set tight permissions when creating them, and check defaults of cloud storage.",
  ],
  [
    200,
    "information disclosure exposure leak",
    "The program shows data to people who should not see it.",
    "Send only the fields that are needed, and check answers for leftovers such as internal ids and debug data.",
  ],
  [
    209,
    "error message stack trace",
    "Error messages give away paths, queries or versions.",
    "Show a general message with a number, and keep the details in the log.",
  ],
  [
    532,
    "log secrets logging",
    "Passwords, tokens or personal data end up in log files.",
    "Mask such fields before writing, and limit who can read logs.",
  ],
  [
    117,
    "log injection forging",
    "Line breaks in input create false entries in a log.",
    "Remove line breaks, or write logs in a structured format such as JSON.",
  ],
  [
    778,
    "insufficient logging monitoring",
    "Attacks leave no trace, so nobody notices them.",
    "Log logins, refused access and changes of rights, and raise an alarm for unusual patterns.",
  ],
  [
    312,
    "cleartext storage unencrypted",
    "Sensitive data is stored without encryption.",
    "Encrypt it with a key that is kept elsewhere, and store only what is needed.",
  ],
  [
    319,
    "cleartext transmission http",
    "Sensitive data travels without encryption and can be read on the way.",
    "Use TLS everywhere, redirect from HTTP, and send HSTS.",
  ],
  [
    295,
    "certificate validation tls mitm",
    "The program does not check the certificate of the other side, so an attacker in the middle can pose as it.",
    "Leave the checks of the library switched on, also in tests, and add own authorities to its trust list instead.",
  ],
  [
    327,
    "weak crypto broken algorithm md5 des",
    "An outdated or home-made cipher protects the data.",
    "Use current standards through a proven library: AES-GCM or ChaCha20-Poly1305, SHA-256, TLS 1.2 or newer.",
  ],
  [
    916,
    "weak password hash",
    "Passwords are stored with a fast hash, so stolen ones can be guessed quickly.",
    "Use Argon2id, scrypt or bcrypt with a salt for each password.",
  ],
  [
    330,
    "weak random predictable token",
    "Tokens or keys come from random numbers that can be predicted.",
    "Use the system's secure generator, such as crypto.randomBytes or secrets, with at least 128 bits.",
  ],
  [
    347,
    "jwt signature verification",
    "Signatures are not checked, or not properly, so data can be forged.",
    'Fix the expected algorithm and key in the code, reject "none", and use a maintained library.',
  ],
  [
    345,
    "origin authenticity webhook",
    "The program trusts data without checking where it comes from.",
    "Verify a signature or a secret of the sender before using it.",
  ],
  [
    494,
    "download without integrity check update supply chain",
    "Code is downloaded and run without checking that it is the right one.",
    "Pin versions and checksums, use signed releases, and add integrity attributes to scripts from other sites.",
  ],
  [
    829,
    "untrusted third party script inclusion cdn",
    "A page or program loads code from a place it does not control.",
    "Host it yourself or pin it with a checksum, and drop what is not needed.",
  ],
  [
    1104,
    "outdated vulnerable component dependency",
    "The program relies on parts that nobody maintains any more.",
    "Replace them, watch dependencies automatically, and update in small steps.",
  ],
  [
    444,
    "http request smuggling desync",
    "Two servers in a row disagree where a request ends, so an attacker can slip in a hidden one.",
    "Use HTTP/2 to the last server, refuse unclear requests, and keep all proxies up to date.",
  ],
  [
    942,
    "cors misconfiguration",
    "The server lets foreign websites read answers that are meant for a logged-in user.",
    "Allow only listed origins, and never copy the origin of the request together with credentials.",
  ],
  [
    1021,
    "clickjacking frame",
    "The site can be shown invisibly inside another one, so clicks go somewhere else.",
    "Send frame-ancestors in the Content-Security-Policy, or X-Frame-Options.",
  ],
  [
    614,
    "cookie secure flag",
    "A session cookie is also sent over unencrypted connections.",
    "Set Secure, HttpOnly and SameSite on it.",
  ],
  [
    362,
    "race condition concurrency",
    "Two requests at the same moment get past a check that would stop them one after the other.",
    "Do the check and the change in one step: a transaction with a lock, or a condition in the update itself.",
  ],
  [
    367,
    "toctou time of check",
    "Something changes between the check and the use.",
    "Work on what was checked, such as an open file handle, instead of looking it up again.",
  ],
  [
    400,
    "dos resource exhaustion denial of service",
    "A small request makes the server do a lot of work or use a lot of memory.",
    "Limit size, time and number of everything a user can trigger.",
  ],
  [
    1333,
    "redos regular expression",
    "A pattern takes extremely long on certain input and blocks the program.",
    "Avoid nested repeats, limit the length of the input, or use an engine that cannot backtrack.",
  ],
  [
    20,
    "input validation",
    "Input is used without checking that it has the expected form.",
    "Describe what is allowed (type, length, range) and refuse the rest at the edge of the program.",
  ],
  [
    787,
    "out of bounds write buffer overflow heap stack",
    "The program writes past the end of its memory, which can crash it or run an attacker's code.",
    "Check lengths before writing, compile with protections, test with fuzzing, or use a memory-safe language.",
  ],
  [
    125,
    "out of bounds read",
    "The program reads past the end of its memory and may give away secrets.",
    "Check every length and offset against the real size.",
  ],
  [
    416,
    "use after free",
    "Memory is used after it was given back, which can run an attacker's code.",
    "Make ownership clear, clear pointers after freeing, and test with an address sanitizer.",
  ],
  [
    190,
    "integer overflow wraparound",
    "A number grows past its limit and starts again at a small value, so a check or a size is wrong.",
    "Check before calculating, or use functions that report an overflow.",
  ],
  [
    476,
    "null pointer dereference",
    "The program uses something that is not there and crashes.",
    "Handle missing values where they can occur.",
  ],
  [
    755,
    "exception handling error unhandled",
    "An error is not handled, or handled so that the program goes on in an unsafe state.",
    "Catch errors where something sensible can be done, and refuse instead of allowing when a check fails.",
  ],
];

const simple = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const officialName = (number) => {
  try {
    return simple(readWeakness(`${number}`).weakness);
  } catch {
    return ""; // the name list may no longer have it
  }
};

/**
 * Finds a CWE entry by number or by words.
 * -> { number, entry, others, retired: the number that was asked for }
 */
function findWeakness(given) {
  const text = String(given).trim();
  const number = /^(?:CWE[- ]?)?(\d{1,5})$/i.exec(text)?.[1];
  if (number) {
    const entry = EXPLAINED.find(([cwe, names]) => `${cwe}` === number || names.split(" ").includes(number));
    return { number: `${entry?.[0] ?? number}`, entry, retired: entry && `${entry[0]}` !== number && number };
  }
  const wanted = simple(text)
    .split(" ")
    .filter(Boolean)
    .filter((word) => !["the", "of", "and", "in", "a"].includes(word));
  const fits = EXPLAINED.map((entry) => ({
    entry,
    points: wanted.filter((word) => ` ${entry[1]} ${officialName(entry[0])} `.includes(` ${word} `)).length,
  }))
    .filter(({ points }) => points)
    .sort((a, b) => b.points - a.points);
  if (!fits.length)
    throw new No(
      `Nothing here is called "${oneLine(text, 60)}". Give a number such as CWE-89, or a usual name such as XSS, SSRF, IDOR or path traversal.`,
    );
  const [{ entry, points }] = fits;
  return {
    number: `${entry[0]}`,
    entry,
    others: fits
      .slice(1)
      .filter((other) => other.points === points)
      .slice(0, 4)
      .map((other) => `CWE-${other.entry[0]}`),
  };
}

export default {
  id: "explain_weakness",
  name: "Explain a weakness",
  about:
    "Says in simple words what a kind of security hole is, such as SQL injection, and how it is usually fixed. Works offline.",
  description:
    "Explain a kind of weakness by CWE number or usual name (XSS, SSRF, IDOR …): official name, OWASP 2025 category, what goes wrong and the typical fix. Use it to pick the right CWE for a finding.",
  input: { weakness: { type: "string", description: "For example CWE-89, or path traversal" } },
  required: ["weakness"],
  reach: "none",
  rare: true,
  sample: { weakness: "SQL injection" },
  expect: /CWE-89[^]*prepared statements/,
  run({ weakness: given }) {
    const { number, entry, others = [], retired } = findWeakness(given);
    const { cwe, weakness, owasp } = readWeakness(number);
    return [
      `${cwe}: ${weakness}`,
      ...(retired
        ? [`CWE-${retired} is no longer in the list of weaknesses. This is the closest one there.`]
        : []),
      `OWASP 2025 category: ${owasp ?? "none listed"}`,
      ...(entry
        ? [`\nWhat goes wrong: ${entry[2]}`, `Typical fix: ${entry[3]}`]
        : ["There is no explanation for this one here."]),
      ...(others.length ? [`\nAlso close: ${others.join(", ")}`] : []),
      `More: https://cwe.mitre.org/data/definitions/${number}.html`,
    ].join("\n");
  },
};
