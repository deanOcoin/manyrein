// Guides about proving who somebody is, and staying signed in.
export default [
  {
    id: "authentication",
    name: "Sign-in",
    about: "Weak points of the login itself.",
    also: "authentication, login, brute force, credential stuffing, user enumeration, account enumeration, default password, passwords, broken authentication",
    cwe: [287, 307, 204, 521],
    refs: ["API2:2023 Broken Authentication"],
    tools: ["http_request", "crawl_site", "check_headers"],
    text: `What it is: Everything that lets the wrong person in: names that can be found out, passwords that can be guessed, a second door without the checks of the first.

Where it hides: The login page, the login of the API and of the mobile app, old versions, administration pages with simple browser logins, registration, "stay signed in", and accounts that came with the product.

How to test:
1. Compare the answers for your test account with a wrong password and for a name that does not exist: text, status, size, time. Repeat a few times.
   curl -s -o /dev/null -w "%{http_code} %{size_download} %{time_total}\\n" -d "name=test-a&password=wrong" https://target.example/login
2. Send 10 to 15 wrong passwords for your own account. Is there a delay, a lock or a captcha? Stop there. Never guess passwords of real accounts.
3. Does the same limit hold for the API, for another address, and for another spelling of the name (Test-A)?
4. Which passwords are accepted for a new test account? Try 12345678 and one from a public list.
5. Default accounts: only those in the manual of the product, once, and only if the rules of the test allow it.
6. Does the login work without HTTPS, or with the password in the address?

Real or false alarm: Different texts are real if they are stable in both directions. For time differences, take at least 20 measurements of each kind and compare the middle values. A lock after 100 tries may exist where you stopped at 15: say what you saw.

Worse together with: no second factor, missing limits, and names that are simply mail addresses.

How to fix: Give one answer for both cases and do the same work, also for unknown names. Limit tries per account and per address. Refuse passwords from known leaks and prefer length over odd characters. Store them with Argon2id. Offer passkeys or a second factor. Remove default accounts and forgotten login pages.`,
  },
  {
    id: "sessions",
    name: "Sessions and cookies",
    about: "The session id is as good as the password while it lives.",
    also: "session management, cookie flags, httponly, samesite, session fixation, logout, session timeout",
    cwe: [384, 614, 1004, 1275],
    refs: ["API2:2023 Broken Authentication"],
    tools: ["check_headers", "http_request", "set_session", "identify_text"],
    text: `What it is: After the login, a cookie or token stands for the person. Whoever has it is signed in. It has to be random, well kept, and really end.

Where it hides: Cookies, tokens in the browser's storage, "stay signed in", session ids in addresses, mobile apps, and several applications below one domain.

How to test:
1. Read the cookie as it is set:
   curl -s -D - -o /dev/null -d "name=$TEST_USER&password=$TEST_PASSWORD" https://target.example/login | grep -i set-cookie
   Look for Secure, HttpOnly, SameSite, Path, Domain and the end date.
2. Note the id before and after the login. It has to change, or somebody can plant one beforehand (session fixation).
3. Sign out, then use the old cookie again on a private page. Do the same after a change of the password and after the account was locked.
4. Collect ten new ids and compare them. Is there a time, a counter or a name in them? identify_text helps.
5. How long does an idle session live? Is there a list of sessions that the user can end?

Real or false alarm: Look for private content in the answer to the old cookie, not just for a 200. A missing flag on a cookie that only stores a language is no finding.

Worse together with: XSS while HttpOnly is missing, sessions that live for months, ids in addresses (they end up in logs and other sites), and Domain=.target.example, which hands the cookie to every subdomain.

How to fix: Use the session handling of your framework. Create a new id at login and at every change of rights. End sessions on the server at logout and password change. Set the cookie like this:
   Set-Cookie: __Host-session=…; Path=/; Secure; HttpOnly; SameSite=Lax
Give sessions a limit for idle time and one for total time, and let users end their other sessions.`,
  },
  {
    id: "jwt",
    name: "JSON Web Tokens (JWT)",
    about: "Signed claims that are only as good as the check of the signature.",
    also: "jwt, json web token, bearer token, alg none, key confusion, jwks, token",
    cwe: [347, 345, 287],
    refs: ["API2:2023 Broken Authentication"],
    tools: ["inspect_token", "http_request", "scan_secrets"],
    text: `What it is: A JWT carries claims such as "user 7, role admin" and a signature. If the server checks the signature carelessly, anybody can write their own claims.

Where it hides: Authorization headers, cookies, links in mails, single sign-on, and calls between services.

How to test: Use a harmless private function, for example /api/me. First make sure that it refuses requests without a token.
1. Read the token with inspect_token: algorithm, times, audience, issuer, kid. It also tries signing keys that everybody knows.
2. Change one letter of the claims and keep the signature. It has to be refused.
3. Set the algorithm to none (also None, NONE) and leave the signature empty.
4. If the token is signed with RS256, sign one with HS256 and the public key as the secret. The public key is often at /.well-known/jwks.json.
5. Try an expired token, one of another application or environment, and a refresh token where an access token belongs.
6. Look at kid, jku, x5u and jwk in the header. A server that loads keys from there trusts the visitor. Point them only at a host of your own.
7. Use the token after signing out.

Real or false alarm: It is real when the server behaves as the changed claim says, for example shows your second test account. A 200 from a function that never looks at the token proves nothing.

Worse together with: roles and customers in the claims, one secret for many services, tokens that live for months, and keys in the source code.

How to fix: Fix the allowed algorithm in the code, never take it from the token. Check signature, exp, nbf, iss and aud with the verify function of a maintained library; decode checks nothing. Use a random secret of at least 32 bytes, or a key pair. Ignore keys that the token brings along. Keep access tokens short-lived, and keep a list on the server to end them early.`,
  },
  {
    id: "oauth",
    name: "OAuth and OpenID Connect",
    about: "Sign in with another service, and what can go wrong on the way back.",
    also: "oauth2, oidc, openid, social login, redirect_uri, pkce, state parameter, authorization code, sso",
    cwe: [601, 352, 287, 346],
    refs: ["API2:2023 Broken Authentication"],
    tools: ["http_request", "http_history", "inspect_token", "browser_open"],
    text: `What it is: An application gets a code or token from a provider and signs the user in with it. Mistakes let a code go to the wrong place, or connect the wrong accounts.

Where it hides: "Sign in with …", the redirect address, the state value, connecting accounts by mail address, mobile apps with their own link type (app://), and self-registration of clients.

How to test: Use accounts of your own at both ends.
1. Record the whole way: the first request, the return, and the exchange of the code.
2. Change redirect_uri and only read the answer, do not follow it: another path, another subdomain, https://good.example.evil.example, https://good.example@evil.example.
   curl -s -o /dev/null -D - "https://login.example/authorize?client_id=ID&response_type=code&scope=openid&redirect_uri=https://good.example/other" | grep -i ^location
3. Remove state, or start in one browser and open the return address in another. Is your account now connected there?
4. Leave out code_verifier (PKCE). Use one code twice. Use it with another client.
5. Is an ID token accepted that was made for another client (aud), or with another nonce?
6. Make a provider account with an unconfirmed mail address equal to that of your second test account. Are the two connected?

Real or false alarm: It counts when a code or token would really go to an address that is not registered, or when you end up in the other test account. A provider that shows an error page is right.

Worse together with: open redirects and XSS on the registered host, tokens in the address, and refresh tokens that never end.

How to fix: Compare redirect addresses exactly, as whole texts. Use the authorization code flow with PKCE for every client. Bind state and nonce to the session. Check iss, aud, exp and nonce. Connect accounts only when the user is signed in to both, and only with confirmed addresses. Let codes work once and for a minute.`,
  },
  {
    id: "saml",
    name: "SAML single sign-on",
    about: "Signed XML from another login service, read the wrong way.",
    also: "saml2, sso, xml signature wrapping, xsw, assertion consumer service, identity provider",
    cwe: [347, 290, 611],
    refs: [],
    tools: ["transform_text", "http_request", "inspect_certificate"],
    text: `What it is: A company's login service sends a signed XML message: "this is Jane". The application has to use exactly the part that was signed, and only if the message was meant for it, now.

Where it hides: Addresses such as /saml/acs, /sso and /saml/metadata, and business customers who bring their own login service.

How to test: Use a login service of your own, connected to a test customer.
1. Record SAMLResponse from the browser and decode it with transform_text and from-base64. Is the whole response signed, the assertion, or neither?
2. Remove the signature and send it. Then keep the signature and change the name to your second test user.
3. Signature wrapping: leave the signed assertion in the message, and put a second one, unsigned and with the other name, in front of it.
4. A comment inside the name: test-b@corp.example<!---->.evil.example. Does the application cut it off there?
5. Send the same message twice, and again after its end time (NotOnOrAfter).
6. Send a message for another audience, or from the login service of another test customer.
7. An entity with harmless text shows whether document types are read. See the guide xxe.

Real or false alarm: It is real when you end up signed in as the other test user, or when an old or foreign message is accepted. Messages about a missing relay state mean nothing.

Worse together with: administrators who use the same way in, and one login service that may name users of every customer.

How to fix: Use a maintained library and keep it current; many old ones had exactly these holes. Check the signature first, then read only the element it covers. Demand signed assertions. Check Audience, Recipient, NotOnOrAfter and InResponseTo, and accept each id once. Bind each login service to one customer and its mail domains. Switch document types off in the XML parser.`,
  },
  {
    id: "password-reset",
    name: "Password reset",
    about: "The second door into every account.",
    also: "forgot password, reset token, account recovery, password change, email change",
    cwe: [640, 620, 330],
    refs: ["API2:2023 Broken Authentication"],
    tools: ["http_request", "identify_text", "http_history"],
    text: `What it is: Whoever controls the reset controls the account. The link or code has to be unguessable, short-lived, and tied to one person.

Where it hides: "Forgot password", codes by mail or SMS, changing the mail address, invitations, and support staff who reset on request.

How to test: Use two accounts of your own, A and B, with mailboxes that you can read.
1. Ask for three resets in a row and compare the links. Is there a time, a counter or an account number in the token?
2. Use a link twice. Use the first one after asking for a second. Use it the next day.
3. Ask for a reset for A, and in the last step put the mail address or number of B into the request.
4. Send the request with X-Forwarded-Host: zq7.example and read the link in your own mail. See the guide host-header.
5. Does the answer, or its time, tell whether an address has an account?
6. For codes: how many wrong ones are accepted? Stop after 15.
7. Look for the token in the answer itself, and in requests that the reset page sends to other sites.
8. Try two addresses in one request: {"email": ["a@…", "b@…"]}

Real or false alarm: The proof is that you change the password of B without looking into B's mailbox, or that your own mail contains a foreign host. A long, random token that is merely visible in your own link is normal.

Worse together with: no second factor after the reset, old sessions that stay signed in, and answers that reveal accounts.

How to fix: Create at least 128 random bits, store only their hash, accept them once and for 15 to 60 minutes, and tie them to one account. Build the link from the configuration, not from the request. Give the same answer for every address. Limit requests and tries. End all sessions afterwards, tell the owner by mail, and still ask for the second factor.`,
  },
  {
    id: "mfa",
    name: "Second factor (MFA)",
    about: "A second step that can be skipped, guessed or switched off.",
    also: "mfa, 2fa, two factor, otp, one time password, totp, backup codes, passkey",
    cwe: [308, 304, 307],
    refs: ["API2:2023 Broken Authentication"],
    tools: ["http_request", "http_history", "set_session"],
    text: `What it is: After the password, a code or a key is asked for. It only helps if the server insists on it everywhere, not just the page.

Where it hides: The step between password and code, "remember this device", backup codes, the login of the API and of the mobile app, password reset, and the settings where the second factor is changed.

How to test: Use two accounts of your own with a second factor.
1. Sign in with the password only, do not enter the code, and call a private function with the session you have:
   curl -s https://target.example/api/me -b "$COOKIE_AFTER_PASSWORD"
2. Is there another way in that never asks: an old API, a mobile login, a reset link, single sign-on?
3. Enter 10 to 15 wrong codes. Is there a limit, and does it start again after a new login?
4. Use one code twice. Use a code of account A while signing in as B, also by changing the account number in the second step.
5. Can the second factor be switched off, or a new phone be added, without the password and the old factor?
6. Copy the "remembered device" cookie to another browser and another account.

Real or false alarm: What counts is private data from the server without a valid code. If you change an answer in your own browser and the page only looks signed in, nothing was won.

Worse together with: stolen passwords from other sites, codes by SMS as the only way back, and help desks that switch the second factor off after a phone call.

How to fix: Give the session no rights at all until the second step is done, and check that in one place on the server. Tie codes to one account and one login, accept each once, and start over after five wrong ones. Ask for the password and the old factor before changes, and send a notice. Prefer passkeys or security keys, because fake pages cannot collect them. Apply the same rule to every way in.`,
  },
];
