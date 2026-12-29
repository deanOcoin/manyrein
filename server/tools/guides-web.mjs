// Guides about web pages and APIs: who may do what, and what the browser is
// made to do. `also` are other names people use for the same thing.
export default [
  {
    id: "access-control",
    name: "Access to other people's records (IDOR, BOLA)",
    about: "Changing an id shows or changes data of somebody else.",
    also: "idor, bola, object level authorization, broken object level authorization, insecure direct object reference, horizontal privilege escalation, tenant isolation, authorization",
    cwe: [639, 862],
    refs: ["API1:2023 Broken Object Level Authorization"],
    tools: ["compare_access", "http_request", "map_routes"],
    text: `What it is: The server checks that you are signed in, but not that the record is yours. Another number, id or file name then shows or changes somebody else's data.

Where it hides: Ids in paths, queries, JSON bodies, GraphQL arguments and file names. Look first where few people look: exports, invoices, attachments, previews, share links, bulk and search functions, mobile APIs, old versions such as /v1/, and the last step of a workflow.

How to test:
1. Make two test accounts with the same role, A and B, and one record in each.
2. Collect A's requests that carry an id. Send each again with B's login and nothing else changed:
   curl -s https://target.example/api/invoices/1001 -H "Authorization: Bearer $TOKEN_B"
3. Send it without any login. Move the id to other places: the body, a second parameter, a list ([1001]), another method.
4. For requests that write, change one harmless field of a record that you own, and set it back.
5. Do not guess random ids (UUIDs). Look for where they leak: lists, links, mails, logs.

Real or false alarm: Compare three answers: for the owner, for the other account, and for an id that does not exist. It is real when B gets A's private content, or when a change by B shows up in A's account. A status 200 alone proves nothing: read the body. Data that is public on purpose is no finding.

Worse together with: ids that count up, writing as well as reading, crossing from one customer to another, and fields such as the e-mail address that lead to a takeover.

How to fix: Check on the server, at every request, that this user may do this action with this object. Do it in one shared place, or put the owner into the query itself:
   SELECT * FROM invoices WHERE id = $1 AND owner_id = $2
Refuse by default, and answer 404 for foreign records. Add a test that calls every route as a second user. Random ids are only a second layer.`,
  },
  {
    id: "function-access",
    name: "Functions meant for others (BFLA)",
    about: "A normal user can call what only admins should.",
    also: "bfla, function level authorization, broken function level authorization, admin functions, vertical privilege escalation, missing role check, forced browsing",
    cwe: [862, 285, 425],
    refs: ["API5:2023 Broken Function Level Authorization"],
    tools: ["compare_access", "http_request", "read_api_docs", "map_routes"],
    text: `What it is: The page hides the button for admins, but the server never checks the role. Whoever knows the address can use the function.

Where it hides: Admin paths, other methods on a path you may use (GET is checked, PUT is not), internal and mobile APIs, GraphQL mutations, exports, invitations, "act as this user", bulk actions, and older versions of an API. Scripts and API descriptions often name these functions.

How to test:
1. Write a table: functions down, roles across. Fill it from an admin test account, the API description and the scripts of the page.
2. Send each admin request with a normal account, and once without a login:
   curl -s -i https://target.example/api/admin/users -H "Authorization: Bearer $TOKEN_USER"
3. Try other spellings of a refused path: a slash at the end, /Admin/, /api/v1/ instead of /v2/, and the header X-HTTP-Method-Override.
4. Prefer functions that read. For functions that write, use a test object of your own, or send an empty body. The answer "name is missing" where "forbidden" should come shows that nobody checked the role first.

Real or false alarm: It is real when the answer holds data for admins only, or when the action really happened. A 200 with the login page is none. An error about the input before an error about rights is a strong hint, but no proof.

Worse together with: open registration, functions that change roles or create users, and mass assignment.

How to fix: Refuse by default at the router and let each function name the role it needs. Check on the server, for every version of the API. Keep a test that calls every route with every role and compares the result with the table. Hidden addresses are no protection.`,
  },
  {
    id: "xss",
    name: "Cross-site scripting (XSS)",
    about: "Input becomes code that runs in another person's browser.",
    also: "cross site scripting, reflected xss, stored xss, blind xss, html injection, script injection",
    cwe: [79, 116],
    refs: [],
    tools: ["probe_input", "http_request", "browser_open", "find_risky_flows"],
    text: `What it is: A page treats input as part of itself. A script in it then runs in the browser of whoever opens the page, with that person's login.

Where it hides: Reflected: search, error and 404 pages. Stored: names, comments, file names, SVG pictures, Markdown, and logs or tickets that staff read later. Also data that is printed into a script block.

How to test:
1. Send a harmless mark with the telling characters and look at the raw answer: zq7"'<>
   curl -s "https://target.example/search?q=zq7%22%27%3C%3E" | grep -n zq7
2. See where it lands and what stayed unchanged: in text, in an attribute, inside a script, or in a link.
3. Fit the proof to the place:
   text: <img src=x onerror=console.log(document.domain)>
   attribute: " autofocus onfocus=console.log(1) x="
   script text: '-console.log(1)-'
   link: javascript:console.log(1)
4. Open it in your own browser. Test stored cases with two accounts of yours, and delete the entry afterwards.

Real or false alarm: It is real when the code runs in a real browser for another account. Unchanged < in an answer of type application/json does not run. If only you can put it into your own page, it is weak. Check whether a content security policy stops it, and say so.

Worse together with: pages that admins read, cookies without HttpOnly, a missing policy, and a host that also serves the login.

How to fix: Let the template system escape everything, and escape for the right place (text, attribute, script, link). Avoid innerHTML, dangerouslySetInnerHTML, v-html and "safe" filters. Clean rich text with a maintained library such as DOMPurify. Allow only http and https in links. Add a strict policy as a second layer, and serve uploads from another domain.`,
  },
  {
    id: "dom-xss",
    name: "XSS inside the page's own scripts (DOM XSS)",
    about: "A script of the page writes a link's content into the page as code.",
    also: "dom based xss, client side xss, postmessage, innerhtml, javascript sink",
    cwe: [79, 346],
    refs: [],
    tools: ["find_risky_flows", "browser_open", "browser_run", "search_files"],
    text: `What it is: The page's own script takes text from the address, a message or storage and puts it where the browser runs code. The server may never see it, so server logs and filters do not help.

Where it hides: Sources: location.hash, location.search, document.referrer, window.name, postMessage, localStorage. Dangerous places: innerHTML, outerHTML, document.write, insertAdjacentHTML, eval, new Function, setTimeout with a text, location = …, script.src, and .html() or $(…) of jQuery.

How to test:
1. Search the scripts for the dangerous places, and follow the value back to its source.
2. Put a mark into the hash and look at the living page, not at its source code:
   https://target.example/#zq7<b>x
   document.body.innerHTML.includes("zq7<b>")
3. Harmless proof: #<img src=x onerror=console.log(document.domain)>
4. Messages: open the page in a frame on a page of your own and send it one: frame.contentWindow.postMessage({type: "zq7"}, "*"). Does its listener check event.origin?
5. Redirect parameters that a script reads: next=javascript:console.log(1)

Real or false alarm: It is real when the console prints after nothing more than opening a link. A <script> that was set with innerHTML never runs, so use an event such as onerror before you call a place safe. Decoding matters: browsers encode < in the query, but the script may decode it again.

Worse together with: pages that receive login tokens in the address, old jQuery (before 3.5), listeners that trust every sender, and a missing content security policy.

How to fix: Write text with textContent. Build links with new URL() and allow only https. Clean HTML with DOMPurify right before it is used. Compare event.origin with a fixed list. Turn on Trusted Types (require-trusted-types-for 'script'), which makes the dangerous places refuse plain text.`,
  },
  {
    id: "csp",
    name: "Content security policy (CSP)",
    about: "The rules that tell a browser which scripts may run.",
    also: "content security policy, security headers, nonce, strict dynamic, clickjacking, frame ancestors",
    cwe: [693, 1021],
    refs: [],
    tools: ["check_headers", "http_request", "browser_log"],
    text: `What it is: A header that tells the browser which scripts, frames and targets are allowed. It repairs no injection, but it can stop one from working.

Where it hides: The header Content-Security-Policy, or a meta tag. Content-Security-Policy-Report-Only blocks nothing. Error pages, uploads and old pages often have no policy at all.

How to test:
1. Read it on several pages: the start page, login, an error page, an upload.
   curl -sI https://target.example/ | grep -i content-security
2. Look for holes: 'unsafe-inline' without a nonce or hash, 'unsafe-eval', *, https: or data: for scripts, no object-src, no base-uri, no frame-ancestors, no form-action.
3. Look at the allowed hosts. A public script host, an upload folder on the same host, or an address that answers with a callback (JSONP) lets others bring scripts.
4. Ask twice: a nonce that stays the same is worthless.
5. If you have a harmless script injection, try it in your browser and read the console. It says what was blocked and by which rule.

Real or false alarm: A missing or weak policy alone is a remark about hardening, not a hole. It gains weight when you can show that your harmless proof runs in spite of it. Without frame-ancestors, show a page that can be framed and where one click does something.

Worse together with: any XSS, uploads on the same host, and a missing base-uri, because a base tag then sends all relative scripts elsewhere.

How to fix: Use a strict policy with a new random nonce for each answer:
   script-src 'nonce-RANDOM' 'strict-dynamic'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'
Move inline event handlers into script files. Try it as Report-Only first and read the reports. Send the policy on error pages as well.`,
  },
  {
    id: "csrf",
    name: "Requests forged by other sites (CSRF)",
    about: "Another site makes a visitor's browser change something here.",
    also: "cross site request forgery, xsrf, samesite, anti csrf token, session riding",
    cwe: [352, 1275],
    refs: [],
    tools: ["http_request", "browser_open", "check_headers"],
    text: `What it is: A strange page makes the visitor's browser send a request to your site. The browser adds the cookies by itself, so the request looks genuine.

Where it hides: Everything that changes something and is protected by a cookie alone: e-mail and password changes, payments, invitations, connecting accounts, login and logout. Also GET requests that change data, and JSON functions that accept text/plain or form data.

How to test:
1. Pick a harmless change on your own account, such as the display name or the theme.
2. Send it again without the token, with an empty token, with a token of your second account, as GET, and as text/plain:
   curl -s -X POST https://target.example/settings -b "$COOKIE_A" -H "Origin: https://other.example" -d "theme=dark"
3. Look at the cookie: SameSite=Lax or Strict stops most cases in browsers.
4. Real proof: save a small page on another origin with a form that sends the change by itself, and open it in the browser where you are signed in.

Real or false alarm: curl always sends the cookie you give it, so success in curl is only a hint. It counts when the change arrives from another origin in a current browser. Requests that need an Authorization header are not affected, because browsers never add it by themselves.

Worse together with: changes that lead to a takeover (e-mail, password), cookies with SameSite=None, and weak subdomains, which count as the same site.

How to fix: Use the token of your framework, bound to the session. Set cookies to SameSite=Lax or Strict. Refuse writing requests whose Origin or Sec-Fetch-Site is foreign. Never change data on GET. Ask for the password again before critical changes.`,
  },
  {
    id: "cors",
    name: "Reading answers across origins (CORS)",
    about: "Too open rules let foreign pages read private answers.",
    also: "cross origin resource sharing, access-control-allow-origin, origin reflection",
    cwe: [942, 346],
    refs: ["API8:2023 Security Misconfiguration"],
    tools: ["check_headers", "http_request", "browser_run"],
    text: `What it is: Browsers do not let one site read the answers of another. CORS headers make exceptions. If the server allows every origin and also logins, any page can read a visitor's private data.

Where it hides: APIs for single page apps, copied middleware that sends back whatever Origin came in, patterns that match too much, the origin "null", and leftovers such as http://localhost:3000.

How to test:
1. Ask a private function with a foreign origin and read the headers:
   curl -s -D - -o /dev/null https://target.example/api/me -b "$COOKIE_A" -H "Origin: https://evil.example" | grep -i access-control
2. Try look-alikes one after the other: null, https://target.example.evil.example, https://eviltarget.example, http://target.example, and a subdomain.
3. Real proof: from a page on another origin, in a browser where your test account is signed in:
   fetch("https://target.example/api/me", {credentials: "include"}).then(r => r.text()).then(console.log)

Real or false alarm: All of these have to be true: the foreign origin comes back in Access-Control-Allow-Origin, Access-Control-Allow-Credentials is true, the answer is private, and the cookie is sent across sites (SameSite=None). A star without credentials on public data is fine; browsers refuse a star together with credentials.

Worse together with: XSS on any trusted subdomain, answers that contain tokens, and internal services without a login that a browser in the office can reach.

How to fix: Compare the whole origin with a fixed list and send back only that one, with "Vary: Origin". Never trust null. Allow credentials only where they are needed. CORS protects nobody from direct requests, so every function still needs its own check of rights.`,
  },
  {
    id: "open-redirect",
    name: "Open redirects",
    about: "A trusted link leads to any other site.",
    also: "unvalidated redirect, url redirection, next parameter, return url",
    cwe: [601],
    refs: [],
    tools: ["http_request", "probe_input", "browser_open"],
    text: `What it is: A page sends visitors to whatever address a parameter names. The link begins with a name people trust and ends somewhere else.

Where it hides: Login and logout (next, return, redirect, continue, url), language switches, link counters, OAuth flows, and scripts that set location from the address.

How to test:
1. Look at the Location header; nothing has to be opened:
   curl -s -o /dev/null -D - "https://target.example/login?next=https://evil.example/" | grep -i ^location
2. If that is refused, try what filters forget: //evil.example, /\\evil.example, https:evil.example, https://target.example@evil.example, https://target.example.evil.example, and encoded forms such as %2f%2fevil.example.
3. Some redirects only happen after signing in: use your test account.
4. Redirects by script: next=javascript:console.log(1). If that runs, it is XSS and more serious.
5. Try a line break (%0d%0aX-Test: 1). A new header in the answer is header injection.

Real or false alarm: It is real when a browser really ends up on the foreign host without another click. "Location: /https://evil.example" stays on the site. A page that warns and shows the full target first is a good solution.

Worse together with: OAuth, where a code or token can travel along to the foreign host, checks against server-side requests that only look at the first address, and phishing with a well-known name. Alone it is usually a low finding.

How to fix: Accept only paths of your own site, and compare origins instead of texts:
   const to = new URL(next, "https://target.example"); if (to.origin !== "https://target.example") to = home
Better still, pass a short name and look the address up in a list. Show a notice before leaving for foreign sites.`,
  },
  {
    id: "websocket",
    name: "WebSockets",
    about: "Live connections that forget the usual checks.",
    also: "web socket, wss, socket.io, signalr, cross site websocket hijacking, cswsh",
    cwe: [1385, 862],
    refs: ["API1:2023 Broken Object Level Authorization"],
    tools: ["websocket_chat", "http_request", "browser_log"],
    text: `What it is: After one HTTP request the connection stays open, and messages go both ways. Checks that every normal request gets are often missing for the messages.

Where it hides: Chats, live prices, notifications, shared editors, admin consoles, GraphQL subscriptions, socket.io and SignalR.

How to test:
1. Record the first request and a few messages in the browser. How does the server know who you are: a cookie, a token in the address, or a first message?
2. Connect with a foreign origin and your test account's cookie: Origin: https://evil.example. Does the server answer 101 and send data?
3. Repeat messages of account A as account B, and change ids, room names and channels.
4. Connect without a login. Then sign out elsewhere: does the open connection keep getting data?
5. Try the usual input tests in messages, with two accounts of yours on both ends: a mark such as zq7"'<> for scripts, one quote for databases.
6. Check that only wss:// is offered, and that an oversized or broken message is refused. A few messages are enough.

Real or false alarm: It is real when B receives A's data, or when a page on another origin gets your account's messages in a real browser. Answering a foreign origin matters only if the cookie travels along. With SameSite=Lax or Strict it does not.

Worse together with: commands for devices or admins, tokens in the address (they end up in logs), and sessions that never end.

How to fix: Compare the Origin with a fixed list at the first request. Use a short-lived ticket instead of a token in the address. Check rights for each message and each subscription. Close connections when the login ends. Give messages a schema, a size limit and a rate limit, and log them like requests.`,
  },
  {
    id: "graphql",
    name: "GraphQL",
    about: "One address with many doors, each of which needs a check.",
    also: "graph ql, introspection, graphql batching, graphql aliases",
    cwe: [862, 639, 770],
    refs: [
      "API1:2023 Broken Object Level Authorization",
      "API3:2023 Broken Object Property Level Authorization",
      "API4:2023 Unrestricted Resource Consumption",
    ],
    tools: ["http_request", "compare_access", "read_api_docs"],
    text: `What it is: Clients ask one address for exactly the fields they want. Every field and every change is a door of its own, and one forgotten check is enough.

Where it hides: /graphql, /api/graphql, /v1/graphql, subscriptions over WebSocket, and mobile apps that use more fields than the web page.

How to test:
1. Ask for the schema:
   curl -s https://target.example/graphql -H "content-type: application/json" -d '{"query":"{__schema{queryType{name} mutationType{name} types{name fields{name}}}}"}'
   If that is off, misspell a field: "Did you mean …" gives names away.
2. Ask for objects of account A as account B, directly and around corners: me, team, members, email.
3. Try changes (mutations) of other roles as a normal user, on objects of your own.
4. Two logins in one request with aliases show whether limits count requests or tries:
   {a: login(name: "me", password: "x") {ok} b: login(name: "me", password: "y") {ok}}
5. Depth and size: one question five levels deep, one list with first: 1000. Never send questions made to hurt.
6. Send it as GET or as a form. If changes work that way, CSRF is possible.

Real or false alarm: Foreign data in the answer is real. An open schema alone is information, not a hole. Errors for a field next to data for others are normal: read the whole answer.

Worse together with: fields such as passwordHash or resetToken in the schema, and limits that aliases get around.

How to fix: Check rights in the business layer, for each object and field, not at the front door. Limit depth, cost, aliases and list sizes. Accept only POST with JSON. Turn schema questions and suggestions off in production, but do not rely on it. In closed apps, allow only known queries.`,
  },
  {
    id: "mass-assignment",
    name: "Fields nobody should set (mass assignment)",
    about: "Extra fields in a request change roles, owners or prices.",
    also: "mass assignment, overposting, autobinding, object injection, bopla, excessive data exposure, rest",
    cwe: [915],
    refs: ["API3:2023 Broken Object Property Level Authorization"],
    tools: ["http_request", "read_api_docs", "compare_access"],
    text: `What it is: The server copies all fields of a request into the stored object. Whoever adds a field that the form never shows can set it.

Where it hides: Profile updates, registration, checkouts, PATCH functions, and frameworks that fill objects by themselves (Rails, Spring, Laravel, Mongoose, Django forms with all fields).

How to test:
1. Compare what reading shows with what the form sends. Interesting are role, isAdmin, verified, ownerId, tenantId, balance, price, discount, plan, createdAt.
2. On your own test account, begin with a harmless field and read it back:
   curl -s -X PATCH https://target.example/api/me -H "Authorization: Bearer $TOKEN_A" -H "content-type: application/json" -d '{"displayName":"zq7","createdAt":"2001-01-01"}'
   curl -s https://target.example/api/me -H "Authorization: Bearer $TOKEN_A"
3. Send a made-up field too, so you know how unknown fields are treated.
4. Only then set a telling one to the value it already has, and, if the rules of the test allow it, to the next higher role of your test account. Set it back.
5. Try other shapes: nested objects, form data, isAdmin and is_admin, a list instead of one value.

Real or false alarm: The answer to the change may only repeat what you sent. It is real when a fresh read shows the new value and it has an effect.

Worse together with: open registration (a new account with role admin), ownerId and tenantId, and prices in orders. The same carelessness often shows too many fields when reading: look for hashes, tokens and private notes.

How to fix: List the allowed fields for each action and refuse the rest, for example with a schema and additionalProperties: false. Keep changes of rights in separate functions with their own checks. Build answers from a list of fields as well. Cover both with tests.`,
  },
  {
    id: "race-conditions",
    name: "Race conditions",
    about: "Two requests at the same moment both pass one check.",
    also: "race condition, toctou, double spend, concurrency, limit overrun, single packet attack",
    cwe: [362, 367],
    refs: ["API6:2023 Unrestricted Access to Sensitive Business Flows"],
    tools: ["race_requests", "http_request"],
    text: `What it is: The server first looks ("is the voucher unused?") and then acts ("mark it as used"). Requests that arrive in between all see the old state.

Where it hides: Vouchers, credit, withdrawals, stock, votes, invitations, free trials, counters for wrong codes, "only one per person", and work on uploaded files. A slow step between looking and acting, such as a call to a payment service, makes it easier.

How to test:
1. Use test data that costs nobody anything: one voucher, one test account.
2. Send five to ten equal requests at the same moment. HTTP/2 over one connection is best, because the network then adds no delay. A simple version:
   for i in 1 2 3 4 5; do curl -s -X POST https://target.example/api/redeem -H "Authorization: Bearer $TOKEN" -d code=TEST1 & done; wait
3. Count the successes, then look at the real state: how often was it redeemed?
4. Reset and repeat three times. Then try two different steps at once, such as "pay" and "change the cart".

Real or false alarm: It is real when the final state breaks the rule: used twice, balance below zero. Several answers with 200 and only one effect are not enough. If it works in one of three runs, say so.

Worse together with: money, rights, and limits against guessing codes.

How to fix: Look and act in one step that the database guarantees, and check how many rows changed:
   UPDATE vouchers SET used_at = now() WHERE code = $1 AND used_at IS NULL
Unique constraints, row locks (SELECT … FOR UPDATE) and one-time request keys help as well. Locks inside one program do not help when several servers run it.`,
  },
  {
    id: "business-logic",
    name: "Business logic",
    about: "Every request is valid, but together they break a rule.",
    also: "logic flaw, workflow bypass, price manipulation, abuse case, business rules",
    cwe: [841, 472],
    refs: ["API6:2023 Unrestricted Access to Sensitive Business Flows"],
    tools: ["http_request", "crawl_site", "race_requests"],
    text: `What it is: The program does what it was told, but the rules have a gap: a negative amount, a skipped step, a discount that counts twice. Scanners cannot find this, because nothing looks broken.

Where it hides: Shops, discounts, refunds, subscriptions, approvals, referral credit, exchange rates, limits per day, and everything with several steps.

How to test:
1. Write down the rules as the owner would say them: "A refund is never larger than the payment." "Nobody approves their own request."
2. Try to break each rule with test data:
   amounts: 0, negative, very large, with decimals, in another currency
   steps: call step 3 directly, repeat one, go back after paying and change the cart
   discounts: twice, combined, after the order was cancelled
   people: approve your own request, use a function after leaving the team
3. Look for values that the browser sends although the server knows them: price, total, user id, role, "paid": true.
4. Compare the final state with the rule, not the messages on the way.
5. Ask the owner about strange but working cases. Some are wanted.

Real or false alarm: It is real when the end state breaks a rule that matters, for example a confirmed test order for 0.00. If a later check corrects it, it is not. Never do this with real money or other people's goods.

Worse together with: automation, race conditions, and actions that cannot be undone.

How to fix: Calculate prices, totals and states on the server from its own data. Describe the allowed steps as states and refuse all others. Limit values and counts per person and per day. Let a second person approve large amounts. Turn every rule into a test, with the misuse as well.`,
  },
  {
    id: "rate-limits",
    name: "Missing limits",
    about: "Without limits, codes can be guessed and bills run up.",
    also: "rate limit, rate limiting, brute force protection, throttling, resource consumption, unbounded, denial of wallet",
    cwe: [307, 770, 799],
    refs: [
      "API4:2023 Unrestricted Resource Consumption",
      "API6:2023 Unrestricted Access to Sensitive Business Flows",
    ],
    tools: ["http_request", "fuzz_request"],
    text: `What it is: Nothing slows down somebody who repeats a request. That allows guessing, copying whole data sets, and running up costs.

Where it hides: Sign-in, codes by SMS or mail, password reset, search, exports, invitations by mail, file conversion, calls to paid services such as AI models, and GraphQL with many questions in one request.

How to test:
1. Stay gentle: 20 to 30 slow requests with your own test account show a limit. This is no load test.
2. Read the answers: 429, Retry-After, RateLimit headers, growing delays, a captcha.
3. What does the limit count? Repeat with a new session, with another spelling of the path (/login/, /v1/login), and with X-Forwarded-For: 198.51.100.7. If the counter starts again, the limit can be avoided.
4. Expensive parameters: compare limit=50 with limit=1000, once each. Is there an upper bound?
5. Ask or read in the code what one request costs: a mail, an SMS, a minute of a processor.

Real or false alarm: Say what the missing limit makes possible: "30 wrong codes for one login were accepted without any delay; the code has six digits." A static page without a limit is no finding. A limit at the network edge may only start at higher numbers, so ask for the settings.

Worse together with: short codes, answers that tell which accounts exist, weak password rules, and services that are paid by use.

How to fix: Limit per account, per address, and in total for critical functions. Keep the counters in one shared place. Believe X-Forwarded-For only from your own proxy. Let codes expire after five wrong tries. Set upper bounds for page sizes, uploads, running time and daily costs, and raise an alarm when they are reached.`,
  },
  {
    id: "information-leaks",
    name: "Too much information",
    about: "Error texts, forgotten files and debug pages that say too much.",
    also: "information disclosure, stack trace, verbose errors, exposed git, env file, directory listing, source map, backup files, debug",
    cwe: [200, 209, 548, 538],
    refs: ["API8:2023 Security Misconfiguration"],
    tools: ["find_paths", "check_headers", "http_request", "crawl_site"],
    text: `What it is: The application tells more than it has to: stack traces, internal names, whole configuration files. Some of it is only help for an attacker, some of it is the way in.

Where it hides: Error pages, /.git/, /.env, backup.zip, *.sql, *.bak, directory listings, /actuator, /debug, /server-status, source maps of scripts, comments, and API answers with more fields than the page shows.

How to test:
1. Provoke small errors: a letter instead of a number, a missing field, an unknown method, broken JSON.
2. Ask for typical forgotten files, a few at a time, and compare with a path that surely does not exist:
   curl -s https://target.example/.git/HEAD
   curl -s -o /dev/null -w "%{http_code} %{size_download}\\n" https://target.example/zq7-does-not-exist
3. Read the scripts for sourceMappingURL, keys and internal addresses.
4. Compare API answers with the page: which fields are never shown?
5. Stop at the first proof. Do not download databases or whole repositories.

Real or false alarm: Look at the content. "ref: refs/heads/main" is a real repository; a 200 with the start page is not. A version number alone is information, unless that version has a known hole that you confirmed.

Worse together with: passwords in configuration files, a repository that shows the source code and its history, and memory dumps with live sessions.

How to fix: Show people a general message with a number, and keep the details in the log. Switch debug modes off in production. Let the web server refuse files that begin with a dot, and publish only the build folder. List allowed fields for every answer. Whatever secret was reachable has to be replaced, not only hidden.`,
  },
  {
    id: "subdomain-takeover",
    name: "Subdomain takeover",
    about: "A forgotten DNS entry points at a service that anybody can claim.",
    also: "dangling dns, dangling cname, hosting takeover, orphaned subdomain",
    cwe: [672],
    refs: [],
    tools: ["find_subdomains", "dns_records", "detect_technology"],
    text: `What it is: A name such as shop.target.example still points at a cloud service, but the page there was deleted. Whoever creates a page with that name at the service controls the subdomain.

Where it hides: CNAME entries to hosting, shop, help desk and storage services, delegated name servers (NS) of zones that no longer exist, and expired domains that are still in use for mail or scripts.

How to test:
1. Collect the names, then look where they point:
   dig +short CNAME shop.target.example
2. Open the name and read the message. Services say it plainly: "NoSuchBucket", "There isn't a GitHub Pages site here", "No such app".
3. Check in the documentation of the service whether a stranger can still claim that name. Many now demand proof of ownership of the domain.
4. The entry, the message and the rule of the service are enough as proof. Claim the name only if the rules of the test clearly allow it. Then put up an empty page with a neutral note, and hand it over.

Real or false alarm: A target that does not exist, at a service that gives names to anybody, is real. A normal 404 of a configured site is not. Neither is an entry that points at an address of the company itself, though a freed cloud address can be a risk of its own.

Worse together with: cookies that are valid for all subdomains, OAuth and CORS rules that trust *.target.example, content security policies with a star, and mail that is accepted from subdomains.

How to fix: Delete the DNS entry first, then the service. Keep a list of who owns which name and why. Check automatically every day for entries that lead nowhere. Use the domain verification of your providers. Give cookies to single hosts, and trust single names instead of a star.`,
  },
  {
    id: "cache",
    name: "Cache poisoning and cache deception",
    about: "A cache gives one person's page, or an attacker's version, to others.",
    also: "web cache poisoning, web cache deception, cdn cache, unkeyed header, cache key",
    cwe: [349, 524],
    refs: [],
    tools: ["http_request", "check_headers"],
    text: `What it is: Poisoning: a request with a trick header changes a page, and the cache then gives the changed page to everybody. Deception: a victim opens a link that looks like a picture or style sheet, and the cache stores the private page behind it.

Where it hides: Content delivery networks and proxies in front of an application. Headers that change the page but are not part of the cache key: X-Forwarded-Host, X-Forwarded-Scheme, X-Original-URL. Paths that the application reads loosely: /account/x.css shows /account.

How to test:
1. Always add a random parameter, so that only your own copy is touched: ?cb=zq7123
2. Find out what is cached: look for Age, X-Cache or CF-Cache-Status, and ask twice.
3. Poisoning: send a marked header, then ask for the same address without it. Is the mark still there?
   curl -s "https://target.example/?cb=zq7123" -H "X-Forwarded-Host: zq7.example" | grep zq7.example
   curl -s "https://target.example/?cb=zq7123" | grep zq7.example
4. Deception: signed in with a test account, open /account/zq7123.css, then ask for the same address without cookies. Do you see your own data?

Real or false alarm: It is real when the second, plain request gets the changed or private content and the cache says HIT. A header that only shows up in the direct answer is a hint. Never test on an address that others use.

Worse together with: script injection through the header, the start page, and private pages that hold tokens.

How to fix: Send Cache-Control: no-store with everything personal. Drop headers at the edge that nobody needs, or make them part of the key. Let the application answer 404 for /account/x.css. Cache by the type that the answer really has, not by the ending of the path.`,
  },
  {
    id: "host-header",
    name: "Trusting the Host header",
    about: "The visitor decides which address ends up in links and mails.",
    also: "host header injection, x-forwarded-host, virtual host, password reset poisoning",
    cwe: [20, 640, 349],
    refs: [],
    tools: ["http_request", "check_headers"],
    text: `What it is: The application builds links from the Host header of the request. But that header comes from the visitor and can say anything.

Where it hides: Password reset and confirmation mails, absolute links, redirects, canonical tags, script addresses, routing to internal sites, and caches.

How to test:
1. Send another name to the same server and look for it in the answer:
   curl -s https://target.example/ -H "Host: zq7.example" | grep -n zq7.example
2. If that is refused, keep the right Host and add X-Forwarded-Host, X-Host or "Forwarded: host=zq7.example".
3. Ask for a password reset for your own test account with such a header, and read the link in the mail. Do not open links that lead to hosts of others.
4. Ask for internal names that are in scope, such as admin.target.example or localhost. Does another site answer?

Real or false alarm: A mail to your own account with a foreign host in its link is real and serious. A changed link in a page that only you see is weak, unless a cache keeps it. An error 400 or 421 for unknown names is the right behaviour.

Worse together with: password resets (the victim clicks, and the secret code goes to the attacker's host), caches, and proxies that send requests on to whatever Host says.

How to fix: Put the public address into the configuration and build every link from it. Accept only a fixed list of hosts (ALLOWED_HOSTS in Django, config.hosts in Rails). Let the web server answer unknown names with an error from its default site. Let your proxy overwrite the X-Forwarded headers, and ignore them when they come from anywhere else.`,
  },
  {
    id: "request-smuggling",
    name: "Request smuggling",
    about: "Two servers in a row disagree where a request ends.",
    also: "http request smuggling, desync, cl.te, te.cl, http2 downgrade, http desync",
    cwe: [444],
    refs: [],
    tools: ["http_request", "detect_technology"],
    text: `What it is: A front server and a back server share one connection for many visitors. If they read the length of a request differently, the rest of one request becomes the beginning of the next visitor's request.

Where it hides: Chains of delivery network, load balancer, proxy and application, especially with HTTP/2 in front and HTTP/1.1 behind, and with old or unusual servers.

How to test: This can hit strangers. Test it only with clear permission, on a test system or at a quiet time, one request at a time.
1. Find out which servers stand in a row, and look for known holes in their versions.
2. Compare timing only. Send a request that has both Content-Length: 4 and Transfer-Encoding: chunked, and whose body is cut off so that only a server that believes the second header waits for more. Use a new connection for each try. curl repairs such requests, so a raw connection or a special tool is needed.
3. If the broken form waits for several seconds and the correct form does not, repeat both three times.
4. Confirm only with two requests of your own on the same connection: the second one gets the answer to a harmless path that you hid in the first. Do nothing that could touch other visitors.

Real or false alarm: Only a stable difference between the broken and the correct form counts. Slow servers, protective filters and normal reuse of connections look similar.

Worse together with: rules that only the front server enforces, caches, and requests of others that end up in stored text.

How to fix: Speak HTTP/2 all the way to the application. Refuse requests that have both length headers, or strange forms of them, as RFC 9112 demands. Keep all servers in the row up to date. If nothing else is possible, do not reuse connections to the back server.`,
  },
  {
    id: "prototype-pollution",
    name: "Prototype pollution",
    about: "One special key changes every object of a JavaScript program.",
    also: "proto pollution, __proto__, constructor prototype, javascript merge",
    cwe: [1321, 915],
    refs: [],
    tools: ["search_files", "find_risky_flows", "check_package", "browser_run"],
    text: `What it is: In JavaScript, all objects inherit from one shared parent. Code that copies keys from input without care lets the key __proto__ write into that parent. The new value then appears in every object.

Where it hides: Own functions for deep merge, clone and set-by-path, old versions of lodash, jQuery and similar libraries, parsers that turn a[b][c]=1 into objects, and loading of JSON settings.

How to test: On a server the change stays until a restart and hits everybody. Test only on a copy of your own.
1. In code, look for loops such as target[key] = source[key] that go deeper by themselves.
2. In a browser, open https://target.example/?__proto__[zq7]=1 and ask in the console: ({}).zq7
3. On a test server, send {"__proto__": {"zq7": "1"}} and the other way, {"constructor": {"prototype": {"zq7": "1"}}}. A harmless sign in Express: {"__proto__": {"json spaces": 7}} makes later JSON answers wider.
4. Search for places where such a value has an effect: options for starting programs, template settings, checks such as if (user.isAdmin).

Real or false alarm: It is real when a new, empty object has your key. An object that only has its own field called "__proto__" is harmless; JSON.parse creates those.

Worse together with: template engines and child processes, where a planted option can lead to running commands, and scripts in the browser that read missing settings, which can lead to XSS.

How to fix: Refuse the keys __proto__, constructor and prototype. Use Map, or Object.create(null), for data with free keys. Check input against a schema first. Ask Object.hasOwn(user, "isAdmin") instead of user.isAdmin. Update the libraries. Node can switch the key off with --disable-proto=delete.`,
  },
];
