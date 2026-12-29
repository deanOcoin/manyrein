// The words and values that find_paths and fuzz_request try, and what makes a found path
// dangerous. Requesting any of these words must not trigger an action.
import { No } from "../reach.mjs";

const words = (text) => text.trim().split(/\s+/);

// --------------------------------------------------------------- paths

export const PATHS = {
  common: words(`
    .env .git/HEAD .git/config .svn/entries .DS_Store .htaccess .htpasswd .well-known/security.txt .well-known/openid-configuration .well-known/assetlinks.json
    robots.txt sitemap.xml security.txt humans.txt crossdomain.xml manifest.json README.md CHANGELOG.md
    admin admin/ admin/login admin.php administrator administrator/ adm backend backoffice cms console control cp dashboard manage manager management moderator panel portal root staff superuser
    login login.php signin sign-in sso saml/metadata auth auth/login oauth/authorize register signup account accounts profile me user users members customers clients
    api api/ api/v1 api/v2 api/v3 api/docs api/users api/health api/status api/config api/openapi.json rest graphql graphiql playground rpc soap wsdl
    swagger swagger.json swagger.yaml swagger-ui.html swagger-ui/index.html swagger/index.html swagger/v1/swagger.json openapi.json openapi.yaml api-docs v2/api-docs v3/api-docs redoc docs documentation
    health healthz health-check status ping version info metrics stats statistics monitor monitoring server-status server-info nginx_status actuator actuator/health actuator/env debug debug/vars debug/pprof/ trace.axd elmah.axd _profiler/phpinfo phpinfo.php info.php test.php
    test tests testing demo dev development staging stage beta old new sandbox qa uat tmp temp cache
    backup backups backup.sql backup.zip backup.tar.gz bak archive dump dump.sql db.sql database.sql database.sqlite db data export exports import site.zip www.zip
    upload uploads files file download downloads documents attachments media private secret internal hidden logs log error_log error.log debug.log reports report
    config config.json config.yml config.js config.php.bak settings settings.json setup install install.php installer upgrade update
    package.json composer.json composer.lock Dockerfile docker-compose.yml .gitignore .gitlab-ci.yml web.config appsettings.json application.yml application.properties
    cgi-bin/ wp-admin/ wp-login.php wp-json/wp/v2/users wp-config.php.bak wp-content/debug.log xmlrpc.php phpmyadmin/ pma/ adminer.php
    jenkins gitlab grafana kibana prometheus jupyter solr/ rabbitmq portainer h2-console
    ws websocket socket.io/ events webhook webhooks callback search cart checkout orders invoices payment billing
    index.php index.php~ index.html.bak index.bak server.js app.js.map main.js.map
  `),
  files: words(`
    .env .env.local .env.dev .env.development .env.staging .env.prod .env.production .env.test .env.example .env.bak .env.backup .env.old .env.save .env~ env env.js env.json
    .git/HEAD .git/config .git/index .git/logs/HEAD .git/packed-refs .gitignore .gitmodules .gitattributes .git-credentials .gitconfig .svn/entries .svn/wc.db .hg/requires .hg/store/00manifest.i
    .DS_Store Thumbs.db .idea/workspace.xml .idea/dataSources.xml .vscode/settings.json .vscode/sftp.json .vscode/launch.json sftp-config.json .ftpconfig
    .htaccess .htpasswd .htaccess.bak .htpasswd.bak .user.ini php.ini web.config web.config.bak httpd.conf nginx.conf
    .aws/credentials .aws/config .ssh/id_rsa .ssh/id_ed25519 .ssh/authorized_keys .ssh/known_hosts id_rsa id_rsa.pub id_ed25519 server.key private.key private.pem key.pem cert.pem ssl.key
    .npmrc .yarnrc .pypirc .netrc .pgpass .my.cnf .dockercfg .docker/config.json .kube/config .bash_history .mysql_history .zsh_history .profile .bashrc
    backup.sql backup.sql.gz backup.zip backup.tar backup.tar.gz backup.tgz backup.bak backup.old backup.json backup.txt
    db.sql db.sql.gz db.zip db.sqlite db.sqlite3 database.sql database.sql.gz database.zip database.sqlite database.db data.sql data.db data.json data.zip dump.sql dump.sql.gz dump.zip dump.rdb mysql.sql users.sql users.csv users.json users.txt
    site.zip site.tar.gz www.zip www.tar.gz web.zip html.zip public.zip public_html.zip source.zip src.zip app.zip old.zip archive.zip release.zip
    config.php config.php.bak config.php.old config.php.save config.php~ config.php.txt config.inc.php config.inc.php.bak config.bak config.old config.json config.yml config.yaml config.xml config.ini config.js config.toml config/database.yml config/secrets.yml config/master.key config/config.json config/app.php
    configuration.php configuration.php.bak settings.php settings.php.bak settings.py settings.json local_settings.py secrets.json secrets.yml credentials.json credentials.txt passwords.txt password.txt
    wp-config.php.bak wp-config.php.old wp-config.php.save wp-config.php~ wp-config.php.txt wp-config.bak .wp-config.php.swp wp-content/debug.log
    database.yml parameters.yml app/config/parameters.yml application.properties application.yml application-dev.yml application-prod.yml appsettings.json appsettings.Development.json appsettings.Production.json connectionstrings.config
    package.json package-lock.json yarn.lock pnpm-lock.yaml composer.json composer.lock Gemfile Gemfile.lock requirements.txt Pipfile Pipfile.lock pyproject.toml go.mod Cargo.toml pom.xml build.gradle
    Dockerfile docker-compose.yml docker-compose.yaml docker-compose.override.yml .dockerignore .gitlab-ci.yml .travis.yml .circleci/config.yml .github/workflows/deploy.yml Jenkinsfile Makefile Procfile terraform.tfstate terraform.tfvars serverless.yml firebase.json google-services.json serviceAccountKey.json
    error_log error.log access.log debug.log app.log application.log laravel.log storage/logs/laravel.log logs/error.log logs/access.log logs/app.log log/development.log log/production.log npm-debug.log
    index.php~ index.php.bak index.php.old index.php.swp .index.php.swp index.html.bak index.html~ index.bak login.php.bak login.php~ main.js.map app.js.map bundle.js.map
    README.md README.txt CHANGELOG.md CHANGELOG.txt INSTALL.txt TODO.txt phpinfo.php info.php test.php
  `),
  api: words(`
    api api/ api/v1 api/v1/ api/v2 api/v2/ api/v3 api/v4 api/beta api/latest api/internal api/private api/public api/admin api/dev api/test api/debug
    api/openapi.json api/openapi.yaml api/swagger.json api/swagger.yaml api/swagger api/swagger-ui api/docs api/docs/ api/doc api/redoc api/schema api/schema.json api/spec api/explorer api/api-docs api/v1/openapi.json api/v1/swagger.json api/v1/docs api/v2/openapi.json api/v2/swagger.json api/v2/docs api/v3/openapi.json
    openapi openapi.json openapi.yaml openapi.yml swagger swagger.json swagger.yaml swagger.yml swagger-ui swagger-ui/ swagger-ui.html swagger-ui/index.html swagger/index.html swagger/ui/index swagger/v1/swagger.json swagger/v2/swagger.json swagger-resources api-docs api-docs.json v1/api-docs v2/api-docs v3/api-docs v3/api-docs.yaml redoc docs docs/ docs.json documentation schema schema.json schema.graphql spec spec.json postman.json postman_collection.json collection.json raml api.raml
    graphql graphql/ graphql/console graphql/schema.json graphiql graphql/playground playground altair voyager api/graphql api/graphiql v1/graphql v2/graphql query gql
    rest rest/ rest/v1 rest/api/latest/serverInfo rest/api/2/serverInfo jsonrpc rpc xmlrpc xmlrpc.php soap services services/ wsdl ws/ odata odata/$metadata _api/web
    api/health api/healthz api/healthcheck api/status api/ping api/version api/info api/metrics api/config api/settings api/env api/me api/user api/users api/users/1 api/users/me api/v1/users api/v1/users/1 api/v1/me api/v1/user api/v2/users api/account api/accounts api/profile api/session api/sessions api/auth api/auth/login api/login api/v1/login api/token api/tokens api/keys api/register api/roles api/permissions api/groups api/orgs api/organizations api/teams
    api/admin/users api/v1/admin api/orders api/products api/items api/invoices api/payments api/customers api/files api/upload api/uploads api/documents api/images api/search api/export api/import api/reports api/logs api/audit api/events api/messages api/notifications api/comments api/posts api/notes api/webhooks api/jobs api/tasks api/stats api/features api/flags
    v1 v1/ v1/users v1/health v1/status v1/docs v2 v2/ v2/users v3 health healthz livez readyz health/live health/ready status ping version info metrics
    actuator actuator/ actuator/health actuator/info actuator/env actuator/metrics actuator/mappings actuator/beans actuator/configprops actuator/loggers actuator/httptrace actuator/heapdump actuator/threaddump actuator/prometheus actuator/gateway/routes env mappings beans heapdump trace jolokia jolokia/list
    oauth/authorize oauth/token oauth2/authorize oauth2/token oauth/jwks .well-known/openid-configuration .well-known/oauth-authorization-server .well-known/jwks.json jwks.json userinfo connect/token
    wp-json/ wp-json/wp/v2/users wp-json/wp/v2/posts api/jsonws telescope/requests horizon/api/stats
  `),
  admin: words(`
    admin admin/ admin.php admin.html admin.asp admin.aspx admin.jsp admin/index.php admin/index.html admin/login admin/login.php admin/login.html admin/home admin/dashboard admin/panel admin/console admin/users admin/user admin/accounts admin/settings admin/config admin/logs admin/backup admin/backups admin/db admin/phpinfo.php admin/upload admin/files admin/reports admin/stats admin/api admin1 admin2 admin_area admin_area/ adminarea adminarea/ admin-console admin-panel adminpanel admin_panel admin-login adminlogin adminLogin admin_login admin-portal
    administrator administrator/ administrator/index.php administration administration/ adm adm/ _admin _admin/ sysadmin sysadmin/ webadmin webadmin/ siteadmin useradmin superadmin super-admin root staff staff/ moderator moderator/ operator support/admin portal/admin user/admin users/admin
    backend backend/ backend/login backoffice backoffice/ back-office bo cms cms/ cms/admin cms/login control control/ controlpanel control-panel cp cp/ cpanel cpanel/ manage manage/ management management/ manager manager/ manager/html host-manager/html panel panel/ dashboard dashboard/ console console/ portal portal/ internal internal/ intranet private secure secure/admin
    login login/ login.php login.html login.aspx login.jsp signin auth/admin auth/login account/login user/login users/sign_in session/new
    wp-admin wp-admin/ wp-login.php wp-admin/admin-ajax.php wp-admin/install.php wp-admin/setup-config.php administrator/manifests/files/joomla.xml typo3 typo3/ typo3/install umbraco umbraco/ sitecore/login ghost ghost/ craft/admin magento/admin user/register core/install.php sites/default/settings.php
    phpmyadmin phpmyadmin/ phpMyAdmin/ phpMyAdmin/index.php pma pma/ myadmin mysql mysqladmin dbadmin db adminer adminer.php adminer/ sqlbuddy pgadmin pgadmin4/ mongo-express redis-commander h2-console h2-console/ websql _utils/
    jenkins jenkins/ jenkins/login gitlab gitea grafana grafana/login kibana app/kibana prometheus prometheus/targets alertmanager jaeger zipkin/ nagios nagios/ zabbix zabbix/ munin/ cacti/ netdata/ portainer portainer/ rancher traefik consul/ui ui/ vault/ui/ airflow/ jupyter jupyter/ hub/login rstudio/ sonarqube/ sonar nexus/ artifactory/ rabbitmq rabbitmq/ activemq/admin hawtio/ druid/index.html flower/ solr solr/ solr/admin/cores eureka/ nacos/ xxl-job-admin/
    jmx-console jmx-console/ web-console invoker/JMXInvokerServlet weblogic/ console/login/LoginForm.jsp axis2/axis2-admin/ struts/webconsole.html manager/status server-status server-info _profiler _profiler/ _debugbar/open telescope horizon horizon/dashboard debug debug/default/view rails/info/properties rails/mailers sidekiq resque delayed_job __debug__/ django-admin/ elmah.axd trace.axd
  `),
};

const KEY_LINES = /^\s{0,20}(?:export )?[A-Z][A-Z\d_]{2,60}\s{0,5}=/m;
const ARCHIVE = /^(?:PK\x03\x04|\x1f\x8b|BZh|7z\xbc\xaf|Rar!|\xfd7zXZ)|^.{257}ustar/s;
const DUMP =
  /\b(?:INSERT INTO|CREATE TABLE|DROP TABLE|CREATE DATABASE)\b|^(?:-- MySQL dump|--\s{1,5}PostgreSQL database dump)/i;

/**
 * Why an exposed path is a problem: [name pattern, severity, why, what its content has to
 * look like to be sure].
 */
export const DANGERS = [
  [
    /(?:^|\/)\.git\/(?:HEAD|config|index|logs\/HEAD|packed-refs)$/,
    "high",
    "The source code and everything ever committed can be downloaded",
    /^ref: refs\/|^[\da-f]{40}|^\[core\]|^DIRC|^# pack-refs/m,
  ],
  [
    /(?:^|\/)\.(?:svn\/(?:entries|wc\.db)|hg\/|bzr\/)/,
    "high",
    "The source code can be downloaded",
    /^\d{1,3}\s|^SQLite format 3|^(?:revlogv1|store|dotencode|fncache)$|Bazaar/m,
  ],
  [
    /(?:^|\/)\.env(?:[.~][\w.]{0,30})?$/,
    "high",
    "Settings of the server, often with passwords and keys",
    KEY_LINES,
  ],
  [
    /(?:id_(?:rsa|ed25519|ecdsa|dsa)|\.key|\.pem)$/,
    "critical",
    "A private key",
    /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/,
  ],
  [
    /\.aws\/credentials$|\.(?:npmrc|pypirc|netrc|pgpass|my\.cnf|git-credentials|dockercfg)$|\.docker\/config\.json$|\.kube\/config$/,
    "critical",
    "Logins for other services",
    /aws_secret|_authToken|password|\bmachine\s|^\S{1,200}:\S{1,200}:\S|https?:\/\/[^\s:]{1,100}:|"auths?"\s{0,5}:|client-key-data|token:/im,
  ],
  [
    /(?:service-?account\w{0,20}|google-services|credentials|secrets?)\.(?:json|ya?ml)$/i,
    "high",
    "Keys or passwords of services",
    /"private_key"|"api_?key"|"current_key"|secret|password/i,
  ],
  [/passwords?\.txt$|credentials\.txt$/i, "high", "A list of passwords", /\S{3,}/],
  [/\.htpasswd(?:\.bak)?$/, "high", "User names with password hashes", /^[^:\s<]{1,60}:[^\s:<]{8,}/m],
  [
    /heapdump$/,
    "critical",
    "A copy of the server's memory, with whatever secrets were in it",
    /^JAVA PROFILE/,
  ],
  [
    /actuator\/(?:env|configprops)$|(?:^|\/)env$/,
    "high",
    "All settings of the server",
    /"(?:propertySources|activeProfiles|contexts)"/,
  ],
  [
    /actuator\/gateway\/routes$|jolokia/,
    "high",
    "It can control the server, not only show it",
    /"(?:route_id|predicate|agent|request)"/,
  ],
  [
    /(?:^|\/)actuator\/?$|actuator\/(?:mappings|beans|loggers|httptrace|threaddump|metrics|prometheus)$/,
    "medium",
    "Inner workings of the server",
    /"_links"|"contexts"|"loggers"|"traces"|"threads"|"names"|^# (?:HELP|TYPE)/m,
  ],
  [/\.(?:sql|dump)$/, "high", "A copy of the database", DUMP],
  [/\.rdb$/, "high", "A copy of the Redis database", /^REDIS\d{4}/],
  [/\.(?:sqlite3?|db)$/, "high", "The database itself", /^SQLite format 3/],
  [/\.(?:zip|tar|tgz|gz|rar|7z)$/, "high", "An archive, often the whole site or its data", ARCHIVE],
  [
    /(?:config|configuration|settings|parameters|database|secrets|local_settings|connectionstrings)[\w.-]{0,30}(?:\.(?:php|inc|ya?ml|json|ini|py|xml|toml|config|bak|old|save|txt)|~)$/i,
    "high",
    "Settings of the server, often with passwords",
    /(?:passw(?:or)?d|secret|api_?key|DB_|connection_?string|dsn|private_key|token)\w{0,30}["']?\s{0,5}(?:=|:|,|=>)/i,
  ],
  [
    /appsettings[\w.]{0,30}\.json$|application[\w-]{0,20}\.(?:properties|ya?ml)$|web\.config(?:\.bak)?$/i,
    "high",
    "Settings of the server, often with passwords",
    /connectionString|password|datasource|<configuration>|"Logging"/i,
  ],
  [
    /terraform\.tf(?:state|vars)$/,
    "high",
    "Cloud set-up with keys in plain text",
    /"terraform_version"|^\w{1,60}\s{0,20}=/m,
  ],
  [
    /(?:php(?:info)?|info|test)\.php$|_profiler\/phpinfo$/,
    "medium",
    "phpinfo shows versions, paths and settings",
    /phpinfo\(\)|<h1 class="p">PHP Version/,
  ],
  [
    /server-status$/,
    "medium",
    "It shows who asks for what at this moment, with addresses",
    /Apache (?:Server )?Status|Server uptime/i,
  ],
  [
    /server-info$|nginx_status$|manager\/status$/,
    "low",
    "Set-up or load of the web server",
    /Apache Server Information|Active connections:|Server Status/i,
  ],
  [
    /debug\/(?:pprof|vars)\/?$/,
    "medium",
    "Debugging of the running program is open",
    /goroutine|"cmdline"|"memstats"/,
  ],
  [
    /(?:trace|elmah)\.axd$|_profiler\/?$|_debugbar|telescope|rails\/info|__debug__/,
    "high",
    "Recorded requests or errors of other users, or debug tools",
    /Application Trace|Error Log for|Symfony Profiler|debugbar|Telescope|Rails version|djdt/i,
  ],
  [
    /(?:^|\/)(?:metrics|prometheus)$|api\/metrics$/,
    "low",
    "Inner numbers of the server",
    /^# (?:HELP|TYPE)|^[a-z_]{3,60}(?:\{[^}]{0,300}\})? [\d.e+-]{1,30}$/m,
  ],
  [
    /(?:^|[\/_.-])(?:error|debug|access|app|application|laravel|development|production|npm-debug)?[._-]?log$/,
    "medium",
    "Logs hold addresses, paths and sometimes logins",
    /\d{4}-\d\d-\d\d|\d\d\/\w{3}\/\d{4}|\[(?:error|warn|info|debug)|\b(?:ERROR|WARN|INFO|DEBUG)\b/i,
  ],
  [/\.(?:bash|zsh|mysql)_history$/, "high", "Commands somebody typed on the server", /^\w{2,30}\s/m],
  [/\.DS_Store$/, "low", "It lists the file names of the folder", /^\0\0\0\x01Bud1/],
  [
    /\.(?:idea|vscode)\/|sftp(?:-config)?\.json$|\.ftpconfig$/,
    "medium",
    "Settings of a developer's editor, sometimes with logins",
    /<project|"(?:host|password|remotePath|version|configurations|[\w.]{3,60})"\s{0,5}:/,
  ],
  [
    /\.(?:php|html?|asp|jsp|py|js)(?:~|\.(?:bak|old|save|swp|txt|orig))$|^\.\w+\.php\.swp$|index\.bak$/,
    "medium",
    "A copy of source code that the server does not run but show",
    /<\?php|<%|^b0VIM|\bimport\b|\bfunction\b|<!doctype/i,
  ],
  [/\.map$/, "low", "The original source of a script", /"sources"\s{0,5}:/],
  [
    /(?:swagger|openapi|api-docs|api\/(?:schema|spec|docs?))[\w./-]{0,40}$/i,
    "low",
    "The API is described in public. Read it with read_api_docs",
    /["']?(?:swagger|openapi)["']?\s{0,5}:|swagger-ui|redoc/i,
  ],
  [/graphiql|playground$|altair$|voyager$/, "low", "A console for GraphQL queries", /graphi?ql/i],
  [
    /h2-console|adminer|phpmyadmin|(?:^|\/)pma\/?|myadmin|pgadmin|mongo-express|redis-commander/i,
    "high",
    "A tool to manage the database",
    /adminer|phpMyAdmin|H2 Console|pgAdmin|Mongo Express|Redis Commander/i,
  ],
  [
    /(?:package(?:-lock)?|composer)\.json$|composer\.lock$|(?:yarn|Gemfile|Pipfile)\.lock$|pnpm-lock\.yaml$|requirements\.txt$|Gemfile$|Pipfile$|pom\.xml$|go\.mod$/,
    "low",
    "It lists the software and its versions",
    /"(?:dependencies|require|packages|name)"|^\S{1,100}[=~<>]=|^GEM$|lockfile|<dependenc|^module /m,
  ],
  [
    /Dockerfile$|docker-compose[\w.]{0,20}\.ya?ml$|\.gitlab-ci\.yml$|\.travis\.yml$|Jenkinsfile$|\.(?:circleci|github)\//,
    "low",
    "It shows how the server is built, sometimes with keys",
    /^FROM |services:|script:|stages:|pipeline|jobs:/m,
  ],
  [/wp-json\/wp\/v2\/users$/, "low", "It lists the user names of WordPress", /"slug"\s{0,5}:/],
];
/** Directory listings, whatever the folder is called. */
export const LISTING = [
  /(?:)/,
  "medium",
  "The server lists the files of this folder",
  /<title>Index of \/|<h1>Index of \/|<title>Directory listing for|\[To Parent Directory\]/i,
];

// -------------------------------------------------------------- values

const SUM = "1337*1337"; // = 1787569, which is unlikely to appear on a page otherwise
const UP = "../../../../../../../..";

export const VALUES = {
  "special characters": [
    "'",
    '"',
    "`",
    "\\",
    "<",
    ">",
    "&",
    ";",
    "|",
    "$",
    "%",
    "%00",
    "%0a",
    "{",
    "}",
    "[",
    "]",
    "(",
    ")",
    "*",
    "?",
    "#",
    "/",
    "//",
    "../",
    "..\\",
    ":",
    "@",
    "!",
    "~",
    "^",
    "+",
    ",",
    "=",
    " ",
    "\t",
    "\r\n",
    "''",
    '""',
    "{}",
    "[]",
    "{{",
    "${",
    "<!--",
    "-1",
    "0",
    "00",
    "1.5",
    "1e309",
    "99999999999999999999",
    "0x10",
    "null",
    "undefined",
    "NaN",
    "true",
    "false",
    "é",
    "漢字",
    "\u{1f600}",
    "\u202e",
    "\ufeff",
    "\u212a",
    "",
    "A".repeat(300),
    "A".repeat(3000),
  ],
  paths: [
    "../etc/passwd",
    "../../etc/passwd",
    `${UP}/etc/passwd`,
    `/${UP}/etc/passwd`,
    `....//....//....//....//....//etc/passwd`,
    `..%2f..%2f..%2f..%2f..%2fetc%2fpasswd`,
    `..%252f..%252f..%252f..%252fetc%252fpasswd`,
    "..%c0%af..%c0%af..%c0%afetc/passwd",
    "/etc/passwd",
    "/etc/hostname",
    "file:///etc/passwd",
    `${UP}/etc/passwd%00.png`,
    "..\\..\\..\\..\\windows\\win.ini",
    "C:\\windows\\win.ini",
    "..%5c..%5c..%5cwindows%5cwin.ini",
    "/WEB-INF/web.xml",
    "../WEB-INF/web.xml",
    "../package.json",
    "../composer.json",
    "../index.php",
    "php://filter/convert.base64-encode/resource=index",
    "/proc/self/status",
    "..;/",
    "%2e%2e/",
    ".",
    "..",
    "./",
    "~",
    "CON",
  ],
  // Only conditions that narrow a query. "OR 1=1" inside an UPDATE or DELETE would affect
  // every row.
  sql: [
    "'",
    "''",
    '"',
    '""',
    "`",
    "\\",
    "')",
    "'))",
    "1'1",
    "1 AND 1=1",
    "1 AND 1=2",
    "' AND '1'='1",
    "' AND '1'='2",
    "%' AND '1%'='1",
    "%' AND '1%'='2",
    '" AND "1"="1',
    '" AND "1"="2',
    "') AND ('1'='1",
    "') AND ('1'='2",
    "1-0",
    "1-1",
    "1*1",
    "1/0",
    "'||'",
    "'+'",
    "' '",
    "%",
    "_",
    "1 ORDER BY 1-- -",
    "1 ORDER BY 99-- -",
    "' ORDER BY 1-- -",
    "' ORDER BY 99-- -",
    "' UNION SELECT NULL-- -",
    "' UNION SELECT NULL,NULL-- -",
    "' UNION SELECT NULL,NULL,NULL-- -",
    "' UNION SELECT NULL,NULL,NULL,NULL-- -",
    "' AND 1=CAST('a' AS INT)-- -",
    "' AND extractvalue(1,concat(0x7e,version()))-- -",
    "/**/",
    "0x31",
    "CHAR(49)",
    "\u02bc",
    "\uff07",
  ],
  xss: [
    "<b>x</b>",
    '"><b>x</b>',
    "'><b>x</b>",
    "<img src=x onerror=alert(1)>",
    "<svg onload=alert(1)>",
    '" autofocus onfocus=alert(1) x="',
    "' autofocus onfocus=alert(1) x='",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<b>x</b>",
    "</script><script>alert(1)</script>",
    "</title><b>x</b>",
    "</textarea><b>x</b>",
    "';alert(1)//",
    '";alert(1)//',
    "\\';alert(1)//",
    "${alert(1)}",
    "-alert(1)-",
    "'-alert(1)-'",
    "<details open ontoggle=alert(1)>",
    "<ScRiPt>alert(1)</sCrIpT>",
    "<a href=javascript:alert(1)>x</a>",
    '<iframe srcdoc="<b>x</b>">',
    "<svg><a href=x>x</a></svg>",
    "<!--><b>x</b>",
    "]]><b>x</b>",
    "&lt;b&gt;x&lt;/b&gt;",
    "&#60;b&#62;x",
    "%3Cb%3Ex",
    "<<b>x</b>",
    "<b/x>x</b>",
    "\u2028alert(1)",
    "{{constructor.constructor('alert(1)')()}}",
  ],
  ssti: [
    `{{${SUM}}}`,
    `\${${SUM}}`,
    `<%= ${SUM} %>`,
    `#{${SUM}}`,
    `*{${SUM}}`,
    `{${SUM}}`,
    `@(${SUM})`,
    `{{=${SUM}}}`,
    `[[\${${SUM}}]]`,
    `[[${SUM}]]`,
    `{%print(${SUM})%}`,
    `{{print ${SUM}}}`,
    `#set($x=${SUM})$x`,
    `{{'7'*7}}`,
    "{{7|abs}}",
    "{{this}}",
    "{{.}}",
    "{{",
    "${",
    "<%",
    "{%",
    "#{",
    SUM,
  ],
  methods: ["GET", "HEAD", "OPTIONS", "POST", "TRACE", "PROPFIND", "MADEUP"], // other methods could change something
  "content types": [
    "application/json",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "text/plain",
    "text/html",
    "text/xml",
    "application/xml",
    "application/json; charset=utf-16",
    "application/vnd.api+json",
    "application/graphql",
    "application/yaml",
    "application/octet-stream",
    "application/x-java-serialized-object",
    "image/png",
    "text/json",
    "*/*",
    "x",
    "",
  ],
  ids: [
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "10",
    "11",
    "99",
    "100",
    "101",
    "999",
    "1000",
    "1001",
    "10000",
    "123456",
    "2147483647",
    "2147483648",
    "9007199254740993",
    "-1",
    "-2",
    "01",
    "1.0",
    "1e0",
    "0x1",
    "1,2",
    "1;2",
    "1%00",
    "1%20",
    "[1]",
    '{"id":1}',
    "*",
    "%",
    "_",
    "me",
    "self",
    "current",
    "all",
    "any",
    "admin",
    "root",
    "null",
    "undefined",
    "NaN",
    "true",
    "00000000-0000-0000-0000-000000000000",
    "11111111-1111-1111-1111-111111111111",
    "ffffffff-ffff-ffff-ffff-ffffffffffff",
    "000000000000000000000001",
    "",
  ],
};

const MOST_VALUES = 300;

/** Collects the values of one call without duplicates. -> { values, name, left } */
export function valuesOf({ payloads, set, range }) {
  if (payloads != null) {
    if (!payloads.length) throw new No("The list of payloads is empty.");
    const values = [...new Set(payloads.map((value) => value.slice(0, 20_000)))];
    return {
      values: values.slice(0, MOST_VALUES),
      name: `${Math.min(values.length, MOST_VALUES)} values of its own (${values
        .slice(0, 5)
        .map((value) => JSON.stringify(value.slice(0, 30)))
        .join(", ")}${values.length > 5 ? ", …" : ""})`,
      left: Math.max(0, values.length - MOST_VALUES),
    };
  }
  const name = set ?? (range ? "numbers" : "");
  if (name === "numbers") {
    const [, from, to] = (range ?? "1-50").match(/^\s*(\d{1,15})\s*-\s*(\d{1,15})\s*$/) ?? [];
    if (!from || +to < +from) throw new No('Write the range as "1-200".');
    const many = +to - +from + 1;
    return {
      values: Array.from({ length: Math.min(many, MOST_VALUES) }, (_, i) =>
        String(+from + i).padStart(from.length, "0"),
      ),
      name: `the numbers ${from} to ${many > MOST_VALUES ? +from + MOST_VALUES - 1 : to}`,
      left: Math.max(0, many - MOST_VALUES),
    };
  }
  if (!Object.hasOwn(VALUES, name))
    throw new No(`Give payloads, or one of these sets: numbers, ${Object.keys(VALUES).join(", ")}.`);
  return {
    values: VALUES[name],
    name: `the set "${name}" (${name === "methods" ? VALUES.methods.join(", ") : `${VALUES[name].length} values`})`,
    left: 0,
  };
}

// -------------------------------------------------------- not for guessing

const PASSWORD =
  /passw|passphrase|passcode|pwd|(?:one[-_]?time|verification|security|login|auth|sms)[-_]?code|(?:^|[^a-z])(?:pass|pw|psw|pin|otp|totp|mfa|2fa|tan)(?:$|[^a-z])/i;
/** Names such as "password", "newPassword" or "user[pwd]". */
export const isPasswordField = (name) => PASSWORD.test(name.replace(/([a-z\d])([A-Z])/g, "$1_$2"));

const COMMON = new Set(
  words(
    "123456 12345678 123456789 1234567890 12345 111111 000000 123123 654321 password password1 password123 passw0rd p@ssw0rd qwerty qwerty123 qwertyuiop abc123 iloveyou letmein welcome welcome1 monkey dragon football baseball sunshine princess master shadow superman batman trustno1 1q2w3e4r 1qaz2wsx zaq12wsx changeme secret123 admin123 admin1234 root123 toor starwars whatever freedom",
  ),
);
const SEASONAL =
  /^(?:spring|summer|autumn|fall|winter|welcome|passw(?:or|0r)d|p@ssw(?:or|0r)d|qwerty|letmein|admin|company|january|monday)[\W_]?\d{1,4}[\W_]?$/i;
/** A list with three of the most common passwords is a password list. */
export const looksLikePasswords = (values) =>
  values.filter((value) => COMMON.has(value.toLowerCase()) || SEASONAL.test(value)).length >=
  Math.min(3, Math.max(2, values.length));
