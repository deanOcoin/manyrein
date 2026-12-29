// Guides about input that reaches a database, a command line, a parser or a
// file system on the server.
export default [
  {
    id: "sql-injection",
    name: "SQL injection",
    about: "Input becomes part of a database query.",
    also: "sqli, sql, blind sql injection, union select, time based injection, second order",
    cwe: [89],
    refs: [],
    tools: ["probe_input", "http_request", "find_risky_flows", "scan_code"],
    text: `What it is: The program glues input into the text of a query. A quote ends the value, and what follows is read as SQL.

Where it hides: Search, filters, ids, cookies, headers that are logged, reports, names of columns for sorting (they cannot be bound as values), raw queries next to an ORM, and values that are stored first and used in a query later.

How to test:
1. One quote, then two. An error or an empty page that is gone with two quotes is a strong sign:
   curl -s "https://target.example/items?q=lamp%27"   and   …?q=lamp%27%27
2. Pairs that must differ only if they are read as SQL:
   numbers: id=5 AND 1=1   id=5 AND 1=2   id=6-1
   texts:   lamp' AND 'a'='a   lamp' AND 'a'='b
   sorting: sort=(CASE WHEN 1=1 THEN name ELSE price END)
3. If nothing is visible, ask for a short pause, three times with 0 and three times with 3 seconds: '||pg_sleep(3)-- (PostgreSQL), ' AND SLEEP(3)-- - (MySQL), '; WAITFOR DELAY '0:0:3'-- (SQL Server).
4. Smallest proof: read one harmless value, such as version(). Stop there. Never copy tables.
5. Never use OR 1=1 in something that writes or deletes. It can hit every row.

Real or false alarm: True and false have to give different answers every time, in both directions, or the pause has to follow your number. One error 500, or a filter that blocks every quote, is not proof yet.

Worse together with: a database user with all rights, error texts on the page, and use before the login.

How to fix: Bind every value: db.query("SELECT * FROM items WHERE id = $1", [id]). For column names and directions, choose from a fixed list. Avoid raw text in ORMs. Give the application a database user with few rights, and keep database errors in the log.`,
  },
  {
    id: "nosql-injection",
    name: "NoSQL injection",
    about: "Input that is a structure instead of a text changes a query.",
    also: "nosql, mongodb injection, mongo operator injection, $ne, $where, elasticsearch",
    cwe: [943],
    refs: [],
    tools: ["http_request", "probe_input", "find_risky_flows"],
    text: `What it is: Document databases take objects as queries. If a request may send an object where a text was expected, operators such as "not equal" slip in.

Where it hides: Logins and filters on MongoDB, JSON bodies that go straight into find(), web frameworks that turn user[$ne]=x into an object, $where with JavaScript, and search services that take whole questions.

How to test: Use your own test account.
1. Replace a text by an object and watch the answer:
   curl -s https://target.example/api/login -H "content-type: application/json" -d '{"name":"test-a","password":{"$ne":""}}'
2. The same as a form: name=test-a&password[$ne]=x
3. True and false: {"$regex":"^a"} against {"$regex":"^b"} on a value you know. Two different answers show that the operator is carried out.
4. In filters: price[$gt]=0 against price[$gt]=999999
5. If $where is used: '||true||' against '&&false&&'. Do not send loops, they stop the database.

Real or false alarm: A login to your own test account with a wrong password is proof enough; do not sign in as somebody else. "Must be a string" is the right answer. An error 500 for an object is a hint to look further.

Worse together with: logins, since every account opens, $where, which runs scripts in the database, and $regex, which reads values letter by letter.

How to fix: Check types before anything else, with a schema: {name: string, password: string}. Turn single values into text with String(value). With Mongoose, switch on sanitizeFilter and strict queries. Turn off scripts in MongoDB (security.javascriptEnabled: false). Never pass a whole request body to the database. Compare passwords with a password hash in the program, not inside the query.`,
  },
  {
    id: "command-injection",
    name: "Command injection",
    about: "Input becomes part of a command line.",
    also: "os command injection, shell injection, argument injection, rce, remote code execution",
    cwe: [78, 77, 88],
    refs: [],
    tools: ["probe_input", "http_request", "find_risky_flows", "scan_code"],
    text: `What it is: The program builds a command as text and gives it to a shell. Characters such as ; or $( ) begin a second command.

Where it hides: Tools around ping and DNS, conversion of pictures, videos and PDF, git and archives, backups, names of uploaded files, and pages of routers and cameras. Even without a shell, a value that begins with "-" can become an option.

How to test:
1. Let the server calculate something, so that a plain echo of your text cannot fool you:
   host=127.0.0.1;echo $((1337*7))   → 9359
   Other separators: | || && and a line break (%0a). Inside a value: $(echo $((1337*7))) or the same in backticks. On Windows: & set /a 1337*7
2. If you see no output, use a short pause: ;sleep 0 and ;sleep 3, three times each.
3. Options: a value such as --version or -h that changes the answer shows argument injection.
4. One harmless command such as id or hostname is the largest proof you need. No files, no shells, no connections.

Real or false alarm: The number 9359 in the answer is proof. Your own text coming back is not. A pause has to follow your number.

Worse together with: programs that run as root, passwords in the environment of the process, free access to the internet, and use before the login.

How to fix: Use a library instead of a command. If a command is needed, start it without a shell and pass a list:
   execFile("ping", ["-c", "1", "--", host])
Accept only values that fit a strict pattern, and put -- in front of them so that they cannot be options. Run the tool with few rights in a sandbox. Do not try to escape by hand; it fails sooner or later.`,
  },
  {
    id: "template-injection",
    name: "Template injection (SSTI)",
    about: "Input becomes part of a template and is calculated on the server.",
    also: "ssti, server side template injection, jinja, twig, freemarker, expression language injection",
    cwe: [1336, 94],
    refs: [],
    tools: ["probe_input", "http_request", "find_risky_flows"],
    text: `What it is: The program puts input into the template itself instead of passing it as a value. The template language then calculates it, and most of these languages can do far more than sums.

Where it hides: Mails and documents that users may design, greeting texts, error pages, reports, marketing tools and content systems. Engines: Jinja2, Twig, Freemarker, Velocity, ERB, Handlebars, Razor, Thymeleaf.

How to test:
1. Send one unusual sum in several notations and look for 1337:
   {{7*191}}   \${7*191}   <%= 7*191 %>   #{7*191}   {7*191}
   curl -s "https://target.example/hello?name=%7B%7B7*191%7D%7D" | grep -n 1337
2. Change the numbers. Does the result follow?
3. Find out which engine it is: {{7*'7'}} gives 7777777 in Jinja2 and 49 in Twig. Error texts often name it.
4. Use curl, not the browser. If the raw answer still has the braces and only the page shows 1337, a script in the browser did it. That is a kind of XSS, not this.
5. Stop at the sum. Do not read the configuration: it holds secrets. Commands only if the rules of the test allow them, and then a single harmless one.

Real or false alarm: The calculated number in the raw answer is proof. The braces coming back unchanged are not. Watch out for pages that contain the number anyway.

Worse together with: engines without limits, where it leads to running commands, and templates that are stored and used for every mail.

How to fix: Never build a template from input. Keep the template fixed and pass input as a value: render("Hello {{ name }}", {name}). If users may write templates, take a language without logic such as Mustache, give it only the values it needs, and run it in a process with few rights.`,
  },
  {
    id: "ssrf",
    name: "Server-side request forgery (SSRF)",
    about: "The server opens an address that a visitor chose.",
    also: "ssrf, server side request forgery, webhook, metadata service, internal network access, url fetch",
    cwe: [918],
    refs: ["API7:2023 Server Side Request Forgery"],
    tools: ["http_request", "probe_input", "find_risky_flows"],
    text: `What it is: The server fetches an address from a request. It stands inside the network, so it reaches services that a visitor cannot.

Where it hides: Webhooks, link previews, "import from address", pictures by address, PDF and screenshot services, XML and SVG files, and "test this connection" buttons.

How to test:
1. Let it fetch something from a host of your own and note who asks: the address and the program. If your own browser asks, it is not SSRF.
2. Show the inside with one harmless target: http://127.0.0.1/ against a port that is surely closed. Compare answers and times. One or two ports are enough.
3. In a cloud, check only whether http://169.254.169.254/ answers. Do not read logins from there.
4. If names or addresses are refused, try other spellings: http://127.1/, http://[::1]/, http://2130706433/, a DNS name that points to 127.0.0.1, and a page of yours that redirects to it.
5. Other kinds of addresses: file:///etc/hostname, and ftp://. Leave out everything that sends data to internal services.

Real or false alarm: It is real when the request comes from the server, or when an answer from the inside shows up. A service whose purpose is to fetch public pages is only a problem if it also reaches private ones.

Worse together with: login data of cloud machines, internal pages without a login, and answers that are shown in full.

How to fix: Allow a fixed list of hosts where possible. Otherwise resolve the name, refuse if any of its addresses is private, and connect to exactly that address, so that a second lookup cannot change it. Check every redirect in the same way, or follow none. Allow only https. Send such requests through a proxy in a separate network. In AWS, demand IMDSv2. Show errors and answers of foreign servers only in general terms.`,
  },
  {
    id: "xxe",
    name: "External entities in XML (XXE)",
    about: "An XML file tells the parser to load other files.",
    also: "xxe, xml external entity, dtd, billion laughs, xml injection, soap",
    cwe: [611, 776],
    refs: [],
    tools: ["http_request", "find_risky_flows", "check_config"],
    text: `What it is: XML can define abbreviations that stand for the content of a file or an address. A parser that obeys reads files on the server or sends requests.

Where it hides: SOAP, SAML, RSS, site maps, settings, SVG pictures, and office files (DOCX and XLSX are XML inside). Some JSON functions also accept XML when the content type says so.

How to test:
1. Is XML accepted at all? Change the content type of a normal request to application/xml.
2. Begin with an abbreviation that only holds text:
   <!DOCTYPE a [<!ENTITY t "zq7">]><a>&t;</a>
   If zq7 comes back, document types are read.
3. One harmless file that everybody on the system may read:
   <!DOCTYPE a [<!ENTITY t SYSTEM "file:///etc/hostname">]><a>&t;</a>
   On Windows: file:///c:/windows/win.ini
4. If nothing comes back, let it call a host of your own: <!DOCTYPE a [<!ENTITY % t SYSTEM "http://zq7.your-host.example/"> %t;]><a/>
5. For uploads, put the same lines into an SVG or into word/document.xml of a DOCX.
6. Never send nested abbreviations that grow. They stop the service.

Real or false alarm: Content of the file in the answer, or a request from the server, is proof. If only step 2 works, that is a remark about hardening.

Worse together with: internal services and cloud metadata, reached as in SSRF, configuration files with passwords, and error texts that repeat the content.

How to fix: Switch document types off in the parser. Java: factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true). Python: the package defusedxml. .NET: DtdProcessing.Prohibit and XmlResolver = null. PHP and libxml: never pass LIBXML_NOENT or LIBXML_DTDLOAD. Refuse XML where only JSON is needed, and keep the parsers current.`,
  },
  {
    id: "deserialization",
    name: "Unsafe deserialization",
    about: "Turning received bytes back into objects can run code.",
    also: "insecure deserialization, java serialization, pickle, unserialize, viewstate, binaryformatter, yaml load, gadget chain",
    cwe: [502],
    refs: [],
    tools: ["identify_text", "find_risky_flows", "scan_code", "check_package"],
    text: `What it is: Some formats store whole objects, and reading them back calls methods of these objects. Whoever writes the bytes chooses what is called.

Where it hides: Cookies, hidden form fields, message queues, caches, session files, imports, and models for machine learning.

How to recognize it:
   Java: bytes ac ed 00 05, in base64 rO0AB. In JSON: "@type" or "@class"
   PHP: O:4:"User":1:{…}
   Python pickle: base64 that begins with gASV
   .NET: AAEAAAD///// and __VIEWSTATE
   Ruby Marshal: bytes 04 08. YAML with !!python/object or !ruby/object

How to test:
1. Identify the format with identify_text, and find in the code where it is read: ObjectInputStream, unserialize, pickle.loads, yaml.load, BinaryFormatter, Marshal.load.
2. Change one harmless value and send it back. A message about a wrong signature means it is protected, as long as the key is secret.
3. In PHP, a changed property of your own object is proof. In Java, an object that only looks up a DNS name of your own shows that foreign objects are read, without running anything.
4. Do not send objects that start programs. The line of code, together with a changed value that was accepted, is enough.

Real or false alarm: The format alone is a lead. It is real when changed data is accepted, or when your DNS server is asked.

Worse together with: libraries on the server that are known for such chains, use before the login, and published machine keys of ASP.NET.

How to fix: Exchange plain data (JSON) and check it with a schema. If old formats must stay, sign them and check the signature before reading. Java: an ObjectInputFilter with a list of allowed classes. PHP: json_decode, or allowed_classes => false. Python: yaml.safe_load, never pickle from outside. .NET: remove BinaryFormatter. PyTorch: weights_only=True or safetensors.`,
  },
  {
    id: "path-traversal",
    name: "Path traversal and file inclusion",
    about: "A file name leads out of its folder.",
    also: "directory traversal, lfi, local file inclusion, dot dot slash, zip slip, arbitrary file read",
    cwe: [22, 73, 98],
    refs: [],
    tools: ["probe_input", "http_request", "find_risky_flows"],
    text: `What it is: The program puts a name from a request into a path. With ../ or a full path, the name points at another file.

Where it hides: Downloads, pictures, language and template settings, log viewers, names of uploads, static files behind a proxy, include() in PHP, and archives whose entries have names such as ../../x.

How to test:
1. Begin with a name that works. Then add a detour that leads to the same file. If x/../help.txt gives the same answer, paths are followed.
2. Ask for one harmless file that everybody on the system may read:
   curl -s --path-as-is "https://target.example/file?name=../../../../../etc/hostname"
   On Windows: ..\\..\\..\\windows\\win.ini
3. If it is refused, try what filters forget: %2e%2e%2f, %252e%252e%252f, ....//, a full path (/etc/hostname), a backslash, and /static/..;/ in front of Java servers.
4. Archives: check with inspect_archive how entries are named, and test unpacking only on a system of your own, because it writes files.
5. Do not read keys, password files or settings. One harmless file proves it.

Real or false alarm: The content of a file from outside the folder is proof. Different messages for "does not exist" and "not allowed" are a hint. The start page with status 200 is nothing.

Worse together with: source code and settings that become readable, writing instead of reading, and include(), which runs the file.

How to fix: Do not take names at all: give each file a number and look the path up. If names are needed, resolve first and compare then:
   const file = path.resolve(base, name); if (!file.startsWith(base + path.sep)) refuse()
Resolve links as well (realpath). Check each entry of an archive in the same way. Run the service with a user that can read only what it needs.`,
  },
  {
    id: "file-upload",
    name: "File uploads",
    about: "Uploaded files that run on the server or in a visitor's browser.",
    also: "unrestricted file upload, webshell, svg xss, mime type, avatar upload",
    cwe: [434],
    refs: [],
    tools: ["http_request", "inspect_file", "browser_open"],
    text: `What it is: Somebody uploads a file that the server runs, that a browser opens as a page of your site, or that breaks the program that processes it.

Where it hides: Profile pictures, attachments, imports, media libraries, support tickets, uploads in several pieces, and direct uploads to cloud storage.

How to test: Use small, harmless files of your own with a clear name, and delete them afterwards.
1. Upload a picture and note the final address, its content type, and who can open it: signed out, with another account?
2. Upload a text file with other endings: .html, .svg, .php, .jsp, .aspx, .phtml, a.php.jpg, a.php., A.PHP. Which are accepted, and how are they served?
3. Does the server run it? If the rules allow it, use a file that only calculates: <?php echo 7*191; ?> has to show 1337.
4. Does the browser run it? An SVG or HTML file with <script>console.log(document.domain)</script>, opened directly. On which domain does it run?
5. Is the content checked, or only the name and the content type that you send?
6. Names: ../a.txt, quotes, very long names. Does a second file with the same name replace the first?
7. Ask for the limits of size and number. Do not fill the disk to find out.

Real or false alarm: An accepted file alone is no finding. It counts when it runs, when it is shown as a page on the main domain, or when strangers can open private files.

Worse together with: storage inside the web folder, old versions of picture and document converters, and staff who open the files.

How to fix: Choose a new random name. Allow a short list of types, by content. Store files outside the web folder, and serve them from another domain with Content-Disposition: attachment and X-Content-Type-Options: nosniff. Save pictures anew before using them. Limit size and number, process files in a sandbox, and check rights at every download.`,
  },
];
