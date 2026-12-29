// What keys, tokens and passwords look like. Most services give theirs a fixed prefix, so
// they are easy to recognize and rarely confused with other text.
//
// [kind, severity, what the text has to contain, pattern]
//   A single search for all of these strings decides which patterns are worth running. If
//   the list is empty, no string is distinctive enough and the pattern always runs.
//   The secret itself is group 1. A pattern without a fixed prefix needs a word next to it
//   that says what it is. Every repeat has an upper limit.

const begin = "(?<![A-Za-z0-9_-])";
const end = "(?![A-Za-z0-9_-])";
const token = (text, flags = "g") => new RegExp(`${begin}(${text})${end}`, flags);
/** A value without a prefix of its own, assigned to a name that says what it is: cloudflare_token = "…" */
const named = (word, text) =>
  new RegExp(`${word}[\\w .:-]{0,30}["']?\\s{0,3}(?:=|:|=>|,)\\s{0,3}["']?(${text})${end}`, "gi");

export const SECRETS = [
  // -------------------------------------------------------------- clouds
  [
    "AWS access key id",
    "high",
    ["AKIA", "ASIA", "ABIA", "ACCA"],
    token("(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}"),
  ],
  [
    "AWS secret key",
    "critical",
    ["secret", "SECRET", "Secret"],
    /(?:aws|amazon|secret)[\w .-]{0,30}(?:key|KEY|Key)["']?\s{0,3}(?:=|:|=>|,)\s{0,3}["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/g,
  ],
  [
    "AWS session token",
    "high",
    ["ession_token", "ESSION_TOKEN", "essionToken"],
    /session_?token["']?\s{0,3}(?:=|:)\s{0,3}["']?([A-Za-z0-9/+=]{100,1200})/gi,
  ],
  [
    "Amazon MWS token",
    "critical",
    ["amzn.mws."],
    token("amzn\\.mws\\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
  ],
  ["Amazon Bedrock key", "critical", ["ABSK"], token("ABSK[A-Za-z0-9+/]{109,269}={0,2}")],
  ["Google API key", "high", ["AIza"], token("AIza[0-9A-Za-z_-]{35}")],
  ["Google OAuth secret", "high", ["GOCSPX-"], token("GOCSPX-[A-Za-z0-9_-]{28}")],
  ["Google access token", "high", ["ya29."], token("ya29\\.[0-9A-Za-z_-]{30,500}")],
  ["Firebase messaging key", "high", [], token("AAAA[A-Za-z0-9_-]{7}:[A-Za-z0-9_-]{140}")],
  ["Azure storage key", "critical", ["AccountKey="], /AccountKey=([A-Za-z0-9+/]{86}==)/g],
  ["Azure shared access key", "critical", ["SharedAccessKey="], /SharedAccessKey=([A-Za-z0-9+/]{43}=)/g],
  ["Azure client secret", "critical", ["Q~"], token("[A-Za-z0-9_~.]{3}\\dQ~[A-Za-z0-9_~.-]{31,34}")],
  [
    "Azure signed link",
    "high",
    ["sig="],
    /[?&]sv=20\d\d-\d\d-\d\d&[^\s"'<>]{0,400}?\bsig=([A-Za-z0-9%/+]{43,70}(?:%3[dD]|=))/g,
  ],
  ["Azure DevOps token", "critical", ["AZDO"], token("[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}")],
  [
    "Azure service key",
    "critical",
    ["ASt", "ACDb", "AzFu", "AzSe", "ASb", "AEh", "ARm"],
    /(?<![A-Za-z0-9+/])([A-Za-z0-9+/_-]{44,76}(?:\+ASt|\+ABa|\+AMC|\+AEh|\+ASb|\+ARm|ACDb|AzFu|AzSe)[A-Za-z0-9+/_-]{5}[AQgw]={1,2})/g,
  ],
  ["DigitalOcean token", "critical", ["dop_v1_", "doo_v1_", "dor_v1_"], token("do[opr]_v1_[a-f0-9]{64}")],
  [
    "Cloudflare token",
    "critical",
    ["loudflare", "LOUDFLARE", "CF_"],
    /(?:cloudflare|\bCF)_?[\w .-]{0,20}(?:token|key)["']?\s{0,3}(?:=|:)\s{0,3}["']?([A-Za-z0-9_-]{40}|[a-f0-9]{37})(?![A-Za-z0-9_-])/gi,
  ],
  ["Cloudflare origin key", "critical", ["v1.0-"], token("v1\\.0-[a-f0-9]{24}-[a-f0-9]{146}")],
  [
    "Heroku key",
    "critical",
    ["HRKU-", "eroku", "EROKU"],
    /(?<![\w-])(HRKU-[A-Za-z0-9_-]{36,70})(?![\w-])|heroku[\w .-]{0,30}["']?\s{0,3}(?:=|:)\s{0,3}["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
  ],
  [
    "Fly.io token",
    "critical",
    ["fm2_", "fo1_"],
    token("fo1_[\\w-]{43}|fm[12][ar]?_[A-Za-z0-9+/]{100,2000}={0,3}"),
  ],
  [
    "Netlify token",
    "critical",
    ["nfp_", "nfc_", "nfo_", "nfu_", "nfb_"],
    token("nf[pcoub]_[A-Za-z0-9]{36,40}"),
  ],
  [
    "Vercel token",
    "critical",
    ["vcp_", "vck_", "vci_", "vca_", "vcr_"],
    token("vc[pkiar]_[A-Za-z0-9]{24,60}"),
  ],
  ["Render key", "critical", ["rnd_"], token("rnd_[A-Za-z0-9]{28,40}")],
  [
    "Supabase key",
    "critical",
    ["sbp_", "sb_secret_"],
    token("sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,60}"),
  ],
  ["PlanetScale key", "critical", ["pscale_"], token("pscale_(?:tkn|pw|oauth)_[\\w.-]{32,64}")],
  ["Neon key", "critical", ["napi_"], token("napi_[a-z0-9]{64}")],
  ["Databricks token", "critical", ["dapi", "dose"], token("(?:dapi|dose)[a-f0-9]{32}(?:-\\d)?")],
  [
    "Terraform Cloud token",
    "critical",
    [".atlasv1."],
    token("[A-Za-z0-9]{14}\\.atlasv1\\.[A-Za-z0-9_-]{60,70}"),
  ],
  ["Vault token", "critical", ["hvs.", "hvb.", "hvr."], token("hv[sbr]\\.[A-Za-z0-9_-]{24,300}")],
  ["Pulumi token", "critical", ["pul-"], token("pul-[a-f0-9]{40}")],
  [
    "Doppler token",
    "critical",
    ["dp.pt.", "dp.st.", "dp.ct.", "dp.sa.", "dp.scim.", "dp.audit."],
    token("dp\\.(?:pt|st|ct|sa|scim|audit)\\.(?:[a-z0-9_-]{2,35}\\.)?[A-Za-z0-9]{40,44}"),
  ],
  [
    "1Password token",
    "critical",
    ["ops_eyJ", "A3-"],
    token(
      "ops_eyJ[A-Za-z0-9+/=]{250,2000}|A3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}",
    ),
  ],
  ["Infisical token", "critical", [], token("st\\.[a-f0-9]{24}\\.[a-f0-9]{32}\\.[a-f0-9]{32}")],
  ["Alibaba Cloud key id", "high", ["LTAI"], token("LTAI[A-Za-z0-9]{12,20}")],
  ["Tencent Cloud key id", "high", ["AKID"], token("AKID[A-Za-z0-9]{32}")],
  ["Yandex Cloud key", "high", ["AQVN"], token("AQVN[A-Za-z0-9_-]{35,38}")],
  ["Akamai key", "critical", ["akab-"], token("akab-[a-z0-9]{16}-[a-z0-9]{16}")],
  [
    "Tailscale key",
    "critical",
    ["tskey-"],
    token("tskey-(?:auth|api|client|scim|webhook)-[A-Za-z0-9]{6,20}-[A-Za-z0-9]{10,40}"),
  ],
  [
    "ngrok token",
    "high",
    ["ngrok", "NGROK", "Ngrok"],
    named("ngrok", "[12][A-Za-z0-9]{26}_[A-Za-z0-9]{20,30}"),
  ],
  ["Cloudinary address", "high", ["cloudinary://"], /cloudinary:\/\/\d{10,20}:([A-Za-z0-9_-]{20,40})@/g],

  // ------------------------------------------- code hosts, packages, CI
  [
    "GitHub token",
    "critical",
    ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"],
    token("gh[pousr]_[A-Za-z0-9]{36,255}"),
  ],
  ["GitHub token", "critical", ["github_pat_"], token("github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}")],
  [
    "GitLab token",
    "critical",
    [
      "glpat-",
      "glptt-",
      "gldt-",
      "glrt-",
      "glcbt-",
      "glft-",
      "glsoat-",
      "glimt-",
      "glagent-",
      "gloas-",
      "glrtr-",
      "glffct-",
    ],
    token(
      "gl(?:pat|ptt|dt|rt|cbt|ft|soat|imt|agent|oas|rtr|ffct)-[A-Za-z0-9_=-]{20,60}(?:\\.[a-z0-9]{2}\\.[a-z0-9]{9})?",
    ),
  ],
  [
    "Bitbucket token",
    "critical",
    ["ATCTT3xFfG", "ATBB"],
    token("ATCTT3xFfG[\\w=-]{150,300}|ATBB[A-Za-z0-9]{28,40}"),
  ],
  ["npm token", "critical", ["npm_"], token("npm_[A-Za-z0-9]{36}")],
  [
    "Package registry login",
    "high",
    ["_authToken", "_password", "_auth"],
    /:_(?:authToken|password|auth)\s{0,3}=\s{0,3}["']?(?!\$\{?|npm_)([^\s"']{12,400})/g,
  ],
  [
    "PyPI token",
    "critical",
    ["pypi-"],
    token("pypi-AgE(?:IcHlwaS5vcmc|NdGVzdC5weXBpLm9yZ)[A-Za-z0-9_-]{50,1000}"),
  ],
  ["RubyGems key", "critical", ["rubygems_"], token("rubygems_[a-f0-9]{48}")],
  ["crates.io token", "critical", [], token("cio[A-Za-z0-9]{32}")],
  ["NuGet key", "critical", ["oy2"], token("oy2[a-z0-9]{43}")],
  ["Docker Hub token", "critical", ["dckr_"], token("dckr_(?:pat|oat)_[A-Za-z0-9_-]{27,40}")],
  [
    "Docker login",
    "high",
    ['"auth"'],
    /"auths"\s{0,9}:[\s\S]{0,300}?"auth"\s{0,9}:\s{0,9}"([A-Za-z0-9+/]{12,400}={0,2})"/g,
  ],
  [
    "Artifactory key",
    "critical",
    ["AKCp", "cmVmdGtu"],
    token("AKCp[A-Za-z0-9]{69,73}|cmVmdGtu[A-Za-z0-9]{56}"),
  ],
  ["Clojars token", "critical", ["CLOJARS_"], token("CLOJARS_[a-z0-9]{60}", "gi")],
  [
    "CircleCI token",
    "critical",
    ["CCIPAT_", "CCIPRJ_"],
    token("CCI(?:PAT|PRJ)_[A-Za-z0-9]{22}_[a-f0-9]{40}"),
  ],
  ["Buildkite token", "critical", ["bkua_"], token("bkua_[a-f0-9]{40}")],
  ["SonarQube token", "high", ["sqp_", "squ_", "sqa_"], token("sq[apu]_[a-f0-9]{40}")],
  [
    "Snyk token",
    "high",
    ["snyk", "SNYK", "Snyk"],
    named("snyk", "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"),
  ],
  [
    "Codecov token",
    "medium",
    ["odecov", "ODECOV"],
    named("codecov", "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}"),
  ],

  // ------------------------------------------------------------- payment
  ["Stripe or Paystack live key", "critical", ["k_live_"], token("(?:sk|rk)_live_[A-Za-z0-9]{24,250}")],
  ["Stripe test key", "low", ["k_test_"], token("(?:sk|rk)_test_[A-Za-z0-9]{24,250}")],
  ["Webhook signing secret", "high", ["whsec_"], token("whsec_[A-Za-z0-9+/=]{32,64}")],
  [
    "Square token",
    "critical",
    ["sq0", "EAAA"],
    token("sq0(?:csp|atp|idp)-[A-Za-z0-9_-]{22,43}|EAAA[A-Za-z0-9_-]{60}"),
  ],
  [
    "Braintree token",
    "critical",
    ["access_token$"],
    /(?<![\w-])(access_token\$production\$[a-z0-9]{16}\$[a-f0-9]{32})(?![\w-])/g,
  ],
  [
    "Shopify token",
    "critical",
    ["shpat_", "shpca_", "shppa_", "shpss_", "shpua_"],
    token("shp(?:at|ca|pa|ss|ua)_[a-fA-F0-9]{32}"),
  ],
  ["Razorpay key", "high", ["rzp_live_"], token("rzp_live_[A-Za-z0-9]{14}")],
  [
    "Plaid token",
    "high",
    ["access-development-", "access-production-"],
    token("access-(?:development|production)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
  ],
  ["Flutterwave key", "critical", ["FLWSECK-"], token("FLWSECK-[a-zA-Z0-9]{32}-X")],
  ["Mercado Pago token", "critical", ["APP_USR-"], token("APP_USR-\\d{10,20}-\\d{6}-[a-f0-9]{32}-\\d{6,12}")],
  ["GoCardless token", "critical", ["ocardless", "OCARDLESS"], named("gocardless", "live_[A-Za-z0-9_-]{40}")],
  [
    "Coinbase key",
    "critical",
    ["organizations/"],
    /organizations\/[0-9a-f-]{36}\/apiKeys\/[0-9a-f-]{36}[\s\S]{0,200}?(-----BEGIN EC PRIVATE KEY-----)/g,
  ],
  [
    "Shipping service key",
    "high",
    ["EZAK", "shippo_live_"],
    token("EZAK[A-Za-z0-9]{54}|shippo_live_[a-f0-9]{40}"),
  ],

  // ---------------------------------------------------- chat, mail, phone
  ["Slack token", "critical", ["xox"], token("xox[abeoprs]-[A-Za-z0-9-]{10,250}")],
  ["Slack app token", "critical", ["xapp-"], token("xapp-\\d-[A-Z0-9]{8,14}-\\d{10,16}-[a-f0-9]{64}")],
  [
    "Slack webhook",
    "high",
    ["hooks.slack.com/"],
    /hooks\.slack\.com\/(?:services|workflows|triggers)\/([A-Za-z0-9+/]{40,80})/g,
  ],
  [
    "Discord bot token",
    "critical",
    [],
    token("[MNO][A-Za-z0-9_-]{23,27}\\.[A-Za-z0-9_-]{6}\\.[A-Za-z0-9_-]{27,38}"),
  ],
  [
    "Discord webhook",
    "high",
    ["/api/webhooks/"],
    /discord(?:app)?\.com\/api\/webhooks\/\d{17,20}\/([A-Za-z0-9_-]{60,80})/g,
  ],
  [
    "Teams webhook",
    "high",
    [".webhook.office.com/"],
    /\.webhook\.office\.com\/webhookb2\/([^\s"'<>]{60,300})/g,
  ],
  [
    "Google Chat webhook",
    "high",
    ["chat.googleapis.com/"],
    /chat\.googleapis\.com\/v1\/spaces\/[\w-]{5,40}\/messages\?[^\s"'<>]{0,200}token=([^\s"'<>&]{20,200})/g,
  ],
  [
    "Telegram bot token",
    "critical",
    [":AA"],
    /(?:(?<![\w:-])|(?<=\/bot))(\d{8,10}:AA[A-Za-z0-9_-]{33})(?![\w-])/g,
  ],
  ["Twilio token", "critical", ["wilio", "WILIO"], named("twilio", "[0-9a-f]{32}")],
  ["SendGrid key", "critical", ["SG."], token("SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}")],
  ["Mailgun key", "critical", ["key-"], token("key-[0-9a-f]{32}")],
  [
    "Mailchimp key",
    "critical",
    ["-us1", "-us2", "-us3", "-us4", "-us5", "-us6", "-us7", "-us8", "-us9"],
    token("[0-9a-f]{32}-us\\d{1,2}"),
  ],
  [
    "Brevo key",
    "critical",
    ["xkeysib-", "xsmtpsib-"],
    token("x(?:key|smtp)sib-[a-f0-9]{64}-[A-Za-z0-9]{16}"),
  ],
  ["Resend key", "critical", [], token("re_[A-Za-z0-9]{8}_[A-Za-z0-9]{24}")],
  [
    "Postmark token",
    "high",
    ["ostmark", "OSTMARK"],
    named("postmark", "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
  ],

  // ------------------------------------------------------ language models
  [
    "Anthropic key",
    "critical",
    ["sk-ant-"],
    token("sk-ant-(?:api|admin|oat|ort)\\d\\d-[A-Za-z0-9_-]{80,120}"),
  ],
  [
    "OpenAI key",
    "critical",
    ["sk-"],
    token("sk-(?:proj|svcacct|admin|None)-[A-Za-z0-9_-]{40,200}|sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}"),
  ],
  ["OpenRouter key", "critical", ["sk-or-"], token("sk-or-v1-[0-9a-f]{64}")],
  [
    "NanoGPT key",
    "critical",
    ["sk-nano-"],
    token("sk-nano-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
  ],
  [
    "Langfuse key",
    "high",
    ["sk-lf-"],
    token("sk-lf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
  ],
  [
    "API key of a model host (DeepSeek, Qwen or similar)",
    "high",
    ["sk-"],
    token("sk-[a-f0-9]{32}|sk-[A-Za-z0-9]{48}"),
  ],
  ["Groq key", "critical", ["gsk_"], token("gsk_[A-Za-z0-9]{52}")],
  ["xAI key", "critical", ["xai-"], token("xai-[A-Za-z0-9]{70,90}")],
  ["Perplexity key", "critical", ["pplx-"], token("pplx-[A-Za-z0-9]{40,60}")],
  [
    "Hugging Face token",
    "critical",
    ["hf_", "api_org_"],
    token("hf_[A-Za-z0-9]{34,40}|api_org_[A-Za-z0-9]{34}"),
  ],
  ["Replicate token", "critical", ["r8_"], token("r8_[A-Za-z0-9]{37}")],
  ["Fireworks key", "critical", ["fw_"], token("fw_[A-Za-z0-9]{22,30}")],
  ["Cerebras key", "critical", ["csk-"], token("csk-[a-z0-9]{48}")],
  ["NVIDIA key", "critical", ["nvapi-"], token("nvapi-[A-Za-z0-9_-]{60,80}")],
  ["Pinecone key", "critical", ["pcsk_"], token("pcsk_[A-Za-z0-9_]{60,90}")],
  ["LangSmith key", "high", ["lsv2_"], token("lsv2_(?:pt|sk)_[a-f0-9]{32}_[a-f0-9]{10}")],
  ["ElevenLabs key", "critical", [], token("sk_[a-f0-9]{48}")],
  ["Tavily key", "high", ["tvly-"], token("tvly-(?:dev-|prod-)?[A-Za-z0-9]{32}")],
  ["Firecrawl key", "high", ["fc-"], token("fc-[a-f0-9]{32}")],
  ["Jina key", "high", ["jina_"], token("jina_[A-Za-z0-9_-]{60}")],

  // --------------------------------------------------- tools and services
  ["Atlassian token", "critical", ["ATATT3"], token("ATATT3[A-Za-z0-9_=-]{100,300}")],
  ["Linear key", "critical", ["lin_"], token("lin_(?:api|oauth)_[A-Za-z0-9]{40,64}")],
  ["Notion token", "critical", ["ntn_", "secret_"], token("ntn_[A-Za-z0-9]{40,60}|secret_[A-Za-z0-9]{43}")],
  ["Airtable token", "critical", [], token("pat[A-Za-z0-9]{14}\\.[a-f0-9]{64}")],
  ["Asana token", "high", ["asana", "ASANA", "Asana"], named("asana", "[0-9]/[0-9]{16,18}:[a-f0-9]{32}")],
  [
    "Figma token",
    "critical",
    ["figd_", "figo_", "figu_", "figoh_", "figor_"],
    token("fig[douh][rh]?_[A-Za-z0-9_-]{38,60}"),
  ],
  [
    "HubSpot token",
    "critical",
    ["pat-na", "pat-eu", "pat-ap"],
    token("pat-(?:na|eu|ap)\\d-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
  ],
  ["Postman key", "critical", ["PMAK-"], token("PMAK-[a-f0-9]{24}-[a-f0-9]{34}")],
  [
    "Grafana token",
    "critical",
    ["glsa_", "glc_"],
    token("glsa_[A-Za-z0-9]{32}_[a-f0-9]{8}|glc_eyJ[A-Za-z0-9+/=]{60,400}"),
  ],
  ["Sentry token", "high", ["sntry"], token("sntrys_eyJ[A-Za-z0-9+/=_-]{80,400}|sntryu_[a-f0-9]{64}")],
  [
    "New Relic key",
    "high",
    ["NRAK-", "NRAA-", "NRIQ-"],
    token("NRAK-[A-Z0-9]{27}|NRAA-[a-f0-9]{27}|NRI[IQ]-[A-Za-z0-9_-]{32}"),
  ],
  [
    "Datadog key",
    "high",
    ["atadog", "ATADOG", "DD_"],
    /(?:datadog|\bdd)[\w .-]{0,20}(?:key|token)["']?\s{0,3}(?:=|:)\s{0,3}["']?([a-f0-9]{40}|[a-f0-9]{32})(?![A-Za-z0-9])/gi,
  ],
  ["Dynatrace token", "critical", ["dt0c01."], token("dt0c01\\.[A-Z0-9]{24}\\.[A-Z0-9]{64}")],
  [
    "LaunchDarkly key",
    "high",
    [],
    token("(?:sdk|api)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"),
  ],
  [
    "Algolia admin key",
    "high",
    ["lgolia", "LGOLIA"],
    named("algolia[\\w .-]{0,10}(?:admin|write|secret)", "[a-f0-9]{32}"),
  ],
  ["Mapbox secret token", "high", ["sk.eyJ"], token("sk\\.eyJ[A-Za-z0-9_-]{50,200}\\.[A-Za-z0-9_-]{20,40}")],
  ["Contentful token", "high", ["CFPAT-"], token("CFPAT-[A-Za-z0-9_-]{43}")],
  ["Typeform token", "high", ["tfp_"], token("tfp_[A-Za-z0-9_.=-]{40,70}")],
  ["Dropbox token", "high", [], token("sl\\.(?:u\\.)?[A-Za-z0-9_-]{130,1500}")],
  ["Okta token", "critical", ["okta", "Okta", "OKTA"], named("okta", "00[A-Za-z0-9_-]{40}")],
  [
    "Salesforce session",
    "critical",
    ["00D"],
    /(?<![\w!])(00D[A-Za-z0-9]{12}![A-Za-z0-9._]{80,200})(?![\w.])/g,
  ],
  ["Facebook token", "high", ["EAA"], token("EAA[A-Za-z0-9]{100,400}")],
  [
    "Twitter bearer token",
    "high",
    ["AAAAAAAAAAAAAAAAAAAAA"],
    /(?<![\w%])(AAAAAAAAAAAAAAAAAAAAA[A-Za-z0-9%]{60,150})(?![\w%])/g,
  ],
  [
    "Zapier webhook",
    "medium",
    ["hooks.zapier.com/"],
    /hooks\.zapier\.com\/hooks\/catch\/(\d{4,10}\/[a-z0-9]{5,12})/g,
  ],
  [
    "Telegram, Intercom or other service key",
    "medium",
    ["waka_", "rdme_", "pnu_", "fio-u-"],
    token(
      "waka_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|rdme_[a-z0-9]{70}|pnu_[a-z0-9]{36}|fio-u-[A-Za-z0-9_=-]{64}",
    ),
  ],
  ["age secret key", "critical", ["AGE-SECRET-KEY-1"], token("AGE-SECRET-KEY-1[0-9A-Z]{58}")],

  // --------------------------------------- keys, databases, other logins
  [
    "Private key",
    "critical",
    ["PRIVATE KEY"],
    /(-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----)(?=[\s\\nr]{0,10}[A-Za-z0-9+/=:\s\\-]{40})/g,
  ],
  [
    "Private key, protected with a password",
    "medium",
    ["ENCRYPTED PRIVATE KEY"],
    /(-----BEGIN ENCRYPTED PRIVATE KEY-----)(?=[\s\\nr]{0,10}[A-Za-z0-9+/=:\s\\-]{40})/g,
  ],
  [
    "Login in an address",
    "high",
    [],
    /\b(?:postgres(?:ql)?|mysql2?|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|clickhouse|cockroachdb|nats|ldaps?|smtps?|ftps?|sftp|ssh|jdbc:\w{2,12}|https?):\/\/[^\s:@/"'<>`{}$]{0,100}:([^\s@/"'<>`{}$]{4,200})@[\w.-]{1,200}/g,
  ],
  [
    "Password of a database connection",
    "high",
    ["assword=", "wd=", "ASSWORD="],
    /(?:Server|Data Source|Host|Initial Catalog|Database)\s{0,3}=[^"'\n]{1,300}?;\s{0,3}(?:Password|Pwd)\s{0,3}=\s{0,3}([^;"'\s{}$]{4,100})/gi,
  ],
  [
    "Password of a database connection",
    "high",
    ["jdbc:"],
    /jdbc:[a-z0-9:]{2,40}\/\/[^\s"']{1,300}?[?&;]password=([^\s&;"'{}$]{4,100})/gi,
  ],
  [
    "JSON Web Token",
    "medium",
    ["eyJ"],
    /(?<![\w.-])(eyJ[A-Za-z0-9_-]{10,2000}\.eyJ[A-Za-z0-9_-]{10,3000}\.[A-Za-z0-9_-]{20,1000})(?![\w-])/g,
  ],
  [
    "Login in a header",
    "high",
    ["Basic "],
    /\bauthorization["']?\s{0,3}(?::|=|,)\s{0,3}["'`]?Basic\s{1,3}([A-Za-z0-9+/]{12,400}={0,2})/gi,
  ],
  [
    "Token in a header",
    "medium",
    ["Bearer ", "bearer "],
    /\b(?:authorization["']?\s{0,3}(?::|=|,)\s{0,3}["'`]?)Bearer\s{1,3}([A-Za-z0-9_~+/.=-]{24,500})/gi,
  ],
  [
    "Password file entry",
    "high",
    ["$apr1$", "$2y$", "$2a$", "$2b$", "{SHA}"],
    /^[\w.@-]{1,60}:(\$(?:apr1|2[aby])\$[./A-Za-z0-9$]{20,80}|\{SHA\}[A-Za-z0-9+/=]{28})/gm,
  ],
  [
    "Netrc login",
    "critical",
    ["machine "],
    /\bmachine\s{1,9}[\w.-]{1,200}\s{1,9}login\s{1,9}\S{1,100}\s{1,9}password\s{1,9}(\S{4,200})/g,
  ],
  [
    "Ansible login",
    "high",
    ["ansible_"],
    /\bansible_(?:ssh_pass|become_pass(?:word)?|password)\s{0,3}[:=]\s{0,3}["']?(?!["']?\{\{|!vault)([^\s"'#]{4,100})/g,
  ],
];

/** A name that stands for a secret, and its value. Anything before the keyword is part of the name. */
export const NAMED =
  /(?:passw(?:or)?d|passwd|passphrase|(?<![a-z])pwd|secret|token|api[_-]?key|access[_-]?key|auth[_-]?key|private[_-]?key|encryption[_-]?key|signing[_-]?key|credential)s?(?:[_-]?(?:key|value|base64|hash|string|prod|production|live|default))?["'\]]{0,2}\s{0,3}(?::=|=>|=(?!=)|:(?!:)|,(?=\s{0,2}["']))\s{0,3}(?:["'`]([^"'`\s]{8,200})["'`]|([^\s"'`,;(){}[\]<>$]{12,200})(?=[\s,;]|$))/gi;

// Placeholders that people write until the real value is filled in.
export const PLACEHOLDER =
  /\{\w{1,40}\}|example|sample|placeholder|changeme|change[_-]me|change[_-]?this|replace|your[_-]?|my[_-]?(?:secret|token|key|api)|<[^>]{0,60}>|\$\{|\{\{|%\(|%s|xxx|\*\*\*|\.\.\.|…|dummy|fake|mock|lorem|todo|insert|redacted|masked|hidden|none|null|undefined|secret[_-]?(?:key|here|value)|abcdefgh|deadbeef|0123456|not[_-]?(?:a[_-]?)?(?:real|secret|used)|invalid|process\.env|os\.environ|getenv|env\(|config\.|settings\./i;
/** Words used in test values and in bad passwords. The rest of the value decides which of the two it is. */
export const WEAK_WORD =
  /foobar|foo_?bar|test|demo|default|password|passwort|12345678|qwerty|letmein|hunter2|s3cr3t/i;
/** Names that contain a secret keyword but hold something else: tokenizer, max_tokens, password_field. */
export const NOT_SECRET_NAME =
  /(?:max|min|num|count|total|input|output|prompt|completion|cached|per|used|limit|budget)[_-]?tokens?|tokens?[_-]?(?:count|limit|budget|usage|type|name|url|uri|endpoint|id|field|file|path|env|header|expir\w*|ttl|address|symbol|list|izer|ize|s?_per)|(?:secret|password|key|credential)s?[_-]?(?:name|field|file|path|url|uri|env|id|ref|arn|label|hint|length|policy|reset|form|input|placeholder|prompt|type|error|manager|store|provider|version|rotation|regex|pattern)|public[_-]?key|key[_-]?(?:id|name|code|press|down|up|board)|csrf|next[_-]?token|page[_-]?token|cancel|tokenize|primary[_-]?key|foreign[_-]?key|cache[_-]?key|sort[_-]?key|partition[_-]?key|integrity|checksum|mock|fake|dummy|sample|example/i;
