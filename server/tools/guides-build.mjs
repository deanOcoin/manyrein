// Guides about how software is built, shipped and run: code, pipelines,
// containers, clouds and Windows networks.
export default [
  {
    id: "secrets-in-code",
    name: "Secrets in code",
    about: "Keys and passwords in repositories, scripts, images and logs.",
    also: "hardcoded credentials, api keys, leaked secrets, env file, git history, credentials in code",
    cwe: [798, 540, 312],
    refs: ["OWASP CICD-SEC-6 Insufficient Credential Hygiene"],
    tools: ["scan_secrets", "find_strings", "git_overview", "inspect_archive"],
    text: `What it is: A key or password lies where many can read it. Deleting the line does not help, because history, copies and logs keep it.

Where it hides: Git history, .env files, scripts of web pages and their source maps, mobile apps, layers of container images, logs of pipelines, test data, wikis, and state files of Terraform.

How to test:
1. Search the current files with scan_secrets, then the history:
   git log --all -p -S"AKIA" -- . | head
   git log --all --diff-filter=D --name-only -- "*.env" "*.pem" "*.key"
2. Look into what is delivered: scripts in the browser, the app package, docker history --no-trunc IMAGE. find_strings with search "key|secret|token" helps.
3. For each hit, find out: which service, test or live, what it may do.
4. Check whether it still works only if the rules allow it, and with the smallest question, such as aws sts get-caller-identity. Never use it to look at data.
5. Write down the place, the kind and the first four characters, not the value.

Real or false alarm: Some keys are meant to be public: publishable keys of payment services, map keys of web pages, Firebase settings. For those, check whether they are limited to your domains. Long random texts in lock files are checksums. Examples in documentation are not secrets, unless somebody uses them for real.

Worse together with: administrator keys of a cloud, keys that sign tokens or app versions, one key for all environments, and public repositories.

How to fix: Replace the key first; that is the only step that really ends the risk. Look into the service's log to see whether it was misused. Then load secrets when the program starts, from a secret store or the environment. Better still, use short-lived identities instead of keys. Check every commit and every push automatically. Clean the history last.`,
  },
  {
    id: "dependencies",
    name: "Dependencies and supply chain",
    about: "Foreign code that you ship, with its holes and its owners.",
    also: "supply chain, vulnerable dependency, npm audit, sbom, typosquatting, dependency confusion, outdated component, malicious package",
    cwe: [1395, 1104, 494],
    refs: ["OWASP CICD-SEC-3 Dependency Chain Abuse"],
    tools: [
      "check_dependencies",
      "check_package",
      "make_sbom",
      "lookup_cve",
      "exploited_now",
      "inspect_archive",
    ],
    text: `What it is: Most of a program is written by strangers. Their mistakes become yours, and whoever takes over one of their accounts can reach your users.

Where it hides: Direct and indirect packages, copies of libraries in the repository, base images of containers, plugins of the build, scripts from foreign servers, actions in pipelines, and downloaded AI models.

How to test:
1. List what is really used, from the lock file, not from the wish list. Then ask for known holes with check_package, or:
   npm audit   pip-audit   osv-scanner scan source -r .
2. For each hit, read the notice: which function, which setting, which input? Is that function called in your code, with input from outside?
3. Look at unusual packages: very new, one owner, a name one letter away from a famous one, commands that run at installation (npm view NAME scripts).
4. Company names: is the name of an internal package still free in the public registry? Only look, do not publish anything.
5. Is the lock file in the repository, with checksums, and does the pipeline use it (npm ci)? Do scripts from other servers carry an integrity value?

Real or false alarm: The version has to match and the weak function has to be reachable. A hole in a tool that only runs on developers' machines is less urgent. A hole that is already being exploited (exploited_now) comes first.

Worse together with: packages without an owner, automatic updates within minutes, and builds that hold passwords while foreign code runs.

How to fix: Update, or remove the package, or block the way to the weak function. Pin versions with checksums. Update regularly in small steps, a few days after a release, unless it closes a hole. Install with --ignore-scripts where possible. Reserve your names, and let the build only use your own registry. Keep a list of all parts (SBOM) for every release.`,
  },
  {
    id: "ci-cd",
    name: "Build pipelines (CI/CD)",
    about: "Whoever controls the pipeline controls what is delivered.",
    also: "ci, cd, github actions, gitlab ci, jenkins, poisoned pipeline, pull_request_target, workflow injection, runner",
    cwe: [94, 829, 250],
    refs: [
      "OWASP CICD-SEC-4 Poisoned Pipeline Execution",
      "OWASP CICD-SEC-1 Insufficient Flow Control Mechanisms",
    ],
    tools: ["check_config", "read_files", "git_overview", "search_files"],
    text: `What it is: A pipeline holds passwords for servers, clouds and registries, and it runs commands from a file in the repository. If strangers influence what it runs, they get all of that.

Where it hides: .github/workflows, .gitlab-ci.yml, Jenkinsfile, scripts called by them, shared runners, caches, artifacts, and keys for publishing.

How to test: Read first. Try things only in a copy of the project that belongs to you.
1. Triggers: pull_request_target or workflow_run together with a checkout of the foreign branch runs a stranger's code with your secrets.
2. Text from outside inside a command:
   run: echo "\${{ github.event.issue.title }}"
   In your copy, an issue with the title a"; echo zq7; echo "b shows whether zq7 is printed by itself.
3. Foreign actions named by tag (@v4) instead of a full commit number.
4. Rights: is "permissions" missing or wide? May the workflow write to the repository or publish packages?
5. Cloud logins with OIDC: does the rule name exactly one repository and branch, or a star?
6. Own runners that also serve public projects. Secrets that appear in logs or artifacts.
7. Who may change the pipeline file without a second person?

Real or false alarm: You need a full path: input from a stranger, a step that runs it, and a secret or a right that is present there. Normal pull_request runs from forks get no secrets, so a hit there weighs little.

Worse together with: keys that publish packages, roles that administer the cloud, and caches shared between branches.

How to fix: Hand text over as a variable and quote it:
   env: { TITLE: "\${{ github.event.issue.title }}" }   run: echo "$TITLE"
Give read rights by default and more only per job. Pin actions to commit numbers. Use short-lived logins tied to one branch. Ask for approval before delivery. Give every job a fresh runner.`,
  },
  {
    id: "docker",
    name: "Docker and containers",
    about: "Settings that open the walls of a container.",
    also: "container, dockerfile, container escape, privileged container, docker socket, compose, podman",
    cwe: [250, 269, 732],
    refs: [],
    tools: ["check_config", "run_scanner", "scan_secrets", "read_files"],
    text: `What it is: A container is a normal process behind thin walls. Some options remove the walls, and then a hole in the application reaches the whole machine.

Where it hides: Dockerfile, compose files, start options, images in the registry, and the control socket of Docker.

How to test:
1. Dockerfile: no USER line (runs as root), base image "latest", secrets in ENV, ARG or COPY, downloads without a checksum.
   docker history --no-trunc IMAGE
2. Options of running containers:
   docker inspect -f '{{.Name}} priv={{.HostConfig.Privileged}} caps={{.HostConfig.CapAdd}} binds={{.HostConfig.Binds}} net={{.HostConfig.NetworkMode}}' $(docker ps -q)
   Dangerous are Privileged, /var/run/docker.sock, the folder / of the host, the network or process space of the host, and SYS_ADMIN.
3. Inside of your own container: id, grep Cap /proc/1/status, ls -l /var/run/docker.sock
4. Is the control port open to the network? curl -s http://HOST:2375/version only reads.
5. Known holes in the packages of the image: trivy image IMAGE

Real or false alarm: If a container can use the socket, it can become root on the host. Showing the version through the socket is proof enough: curl -s --unix-socket /var/run/docker.sock http://localhost/version. A process that is root inside of a tight container is only a remark about hardening.

Worse together with: a hole that runs code in the application, secrets in the environment, and one flat network for all containers.

How to fix: Run as a normal user. Drop all capabilities and set no-new-privileges. Make the file system read-only. Never pass the control socket into a container. Pass secrets as files at run time, and with BuildKit secrets while building. Use small base images, pinned by digest. Set limits for memory and processes, and give each application its own network.`,
  },
  {
    id: "kubernetes",
    name: "Kubernetes",
    about: "Rights, secrets and pods in a cluster.",
    also: "k8s, rbac, service account, pod security, helm, cluster, kubelet, network policy",
    cwe: [269, 250, 1188],
    refs: [
      "OWASP Kubernetes K03 Overly Permissive RBAC Configurations",
      "OWASP Kubernetes K01 Insecure Workload Configurations",
    ],
    tools: ["check_config", "run_scanner", "read_files"],
    text: `What it is: Everything in a cluster goes through one interface. A pod with too many rights, or a user who may start pods, can often reach much more than intended.

Where it hides: Roles and bindings, service accounts, secrets, options of pods, Helm charts, dashboards, and open ports of nodes (10250) or of the database etcd (2379).

How to test: Read with the account that you were given.
1. What may I do?   kubectl auth can-i --list -n NAMESPACE
2. Who has wide rights?
   kubectl get clusterrolebindings -o wide | grep -v "system:"
   Dangerous are stars, reading secrets, creating pods, exec, nodes/proxy, and the verbs escalate, bind and impersonate.
3. Pods without walls: privileged, hostPath, hostNetwork, hostPID, runAsUser 0, and tokens that nobody needs (automountServiceAccountToken).
4. From a test pod: what may its own token do? kubectl auth can-i --list --token="$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)"
5. Can that pod reach other namespaces, or the metadata address of the cloud? If there is no network policy, it usually can.
6. Tools that read: kube-bench, trivy k8s.

Real or false alarm: Describe the path: "code in pod A, whose account may read the secrets of namespace B". The answer "yes" from can-i is proof; you need not read the secrets. They are only base64, so reading them means knowing them.

Worse together with: a hole in the application inside of the pod, a cluster interface that is open to the internet, and cloud roles on the nodes.

How to fix: Give rights per namespace and per task, without stars. Switch off the token where no pod needs it. Enforce the level "restricted" of the pod security standards. Begin with a network policy that refuses everything. Encrypt secrets, or keep them outside. Keep the interface private, install updates, and record who does what.`,
  },
  {
    id: "aws",
    name: "Amazon Web Services (AWS)",
    about: "Rights, storage, network and logs in an AWS account.",
    also: "aws, amazon, s3 bucket, iam policy, ec2 metadata, imds, lambda, cloud security, cloud",
    cwe: [269, 732, 1188],
    refs: [],
    tools: ["run_scanner", "check_config", "read_logs", "scan_secrets"],
    text: `What it is: Amazon secures the machines, the customer secures the settings. Most incidents begin with a leaked key, a role with too many rights, or something that was opened to everybody.

Where it hides: IAM policies and trust rules, S3 buckets, security groups, snapshots and images that are shared, the metadata service of machines, variables of Lambda functions, and old access keys.

How to test: Ask for a role that may only read (SecurityAudit).
1. Who am I?   aws sts get-caller-identity
2. Rights: aws iam get-account-authorization-details. Look for "Action": "*", iam:PassRole together with rights to create things, "Principal": "*", and trust in GitHub or others without a condition for one repository.
3. Users: aws iam generate-credential-report, then get-credential-report. Keys older than 90 days, no second factor, keys of the root user.
4. Storage: aws s3api get-bucket-policy-status --bucket NAME, and from outside: aws s3 ls s3://NAME --no-sign-request. Listing is enough, do not download.
5. Network: aws ec2 describe-security-groups --filters Name=ip-permission.cidr,Values=0.0.0.0/0
6. Machines: is HttpTokens "required" (IMDSv2)?
7. Is CloudTrail on in all regions, and can its logs be deleted by the same people?
prowler runs many of these checks at once.

Real or false alarm: A rule only counts if no other rule takes it back. Check with aws iam simulate-principal-policy. A public bucket for a website is meant to be public.

Worse together with: SSRF in an application and the old metadata service, since that hands over the role of the machine.

How to fix: Use roles and short-lived logins instead of keys. Give only the rights that are used; Access Analyzer shows which. Block public access for the whole account. Demand IMDSv2. Protect the root user with a hardware key. Send logs to a separate account, and set limits for all accounts with service control policies.`,
  },
  {
    id: "azure",
    name: "Microsoft Azure and Entra ID",
    about: "Identities, storage and rights in Azure.",
    also: "azure, entra, azure ad, managed identity, sas token, key vault, storage account, cloud",
    cwe: [269, 732, 1188],
    refs: [],
    tools: ["run_scanner", "check_config", "scan_secrets", "read_logs"],
    text: `What it is: In Azure almost everything hangs on Entra ID, the directory of users and applications. A forgotten application with a password and wide rights is worth more than any open port.

Where it hides: Role assignments on whole subscriptions, app registrations with old secrets, storage accounts with shared keys or long-lived links (SAS), managed identities of machines, automation accounts, guests, and gaps in Conditional Access.

How to test: Ask for the roles Reader and Security Reader.
1. Where am I, and who may do what?
   az account show
   az role assignment list --all --output table
   Look for Owner, Contributor and User Access Administrator on subscriptions, given to applications, guests or single people.
2. Applications with passwords:
   az ad app list --all --query "[].{name:displayName, ends:passwordCredentials[].endDateTime}" --output table
3. Storage:
   az storage account list --query "[].{name:name, public:allowBlobPublicAccess, keys:allowSharedKeyAccess, tls:minimumTlsVersion}" --output table
4. Network rules that allow every source for ports 22, 3389 or databases.
5. Key Vault: who may read secrets, and from which networks?
6. Is a second factor demanded from everybody, also for administrators, guests, and old ways to sign in?
7. Do activity logs go to a place with a long memory?

Real or false alarm: Roles are inherited from above, and a denial or a time-limited role (PIM) can change the picture. Look at the effective rights of one account. A container that is public on purpose is fine if its content is.

Worse together with: secrets of applications in code, machines whose identity may do everything, and links that are valid for years.

How to fix: Use managed identities and federated logins instead of secrets. Give roles on small scopes and for a limited time. Turn off shared keys and public blobs. Demand phishing-resistant sign-in from administrators. Block old sign-in methods. Review applications and guests every few months.`,
  },
  {
    id: "gcp",
    name: "Google Cloud (GCP)",
    about: "Projects, service accounts and open buckets.",
    also: "gcp, google cloud, service account key, gcs bucket, cloud run, compute engine, cloud",
    cwe: [269, 732, 1188],
    refs: [],
    tools: ["run_scanner", "check_config", "scan_secrets", "read_logs"],
    text: `What it is: Rights belong to people and to service accounts, and they are inherited from the organization down to projects and resources. Wide basic roles and downloaded keys are the usual weak points.

Where it hides: The roles Owner and Editor, the default service account of machines (often Editor), key files of service accounts, buckets for allUsers, firewall rules from the default network, API keys without limits, and functions that anybody may call.

How to test: Ask for the roles Viewer and Security Reviewer.
1. Who may do what in this project?
   gcloud projects get-iam-policy PROJECT --format=json
   Look for roles/owner, roles/editor, allUsers, allAuthenticatedUsers, and accounts from outside.
2. Keys that lie around as files:
   gcloud iam service-accounts keys list --iam-account=ACCOUNT --managed-by=user
3. Who may act as another account? Rights such as iam.serviceAccounts.actAs, getAccessToken and signBlob turn small roles into large ones.
4. Storage: gcloud storage buckets get-iam-policy gs://NAME
5. Network: gcloud compute firewall-rules list --filter="sourceRanges:0.0.0.0/0"
6. Machines: which account and scopes do they carry? In a machine of your own, the metadata address answers only with the header Metadata-Flavor: Google, which makes simple SSRF harder.
7. Are data access logs switched on for sensitive services?

Real or false alarm: Follow the inheritance: a role on a folder also counts here, and an organization policy can forbid what a role allows. allAuthenticatedUsers means everybody with a Google account, not only your company.

Worse together with: key files in repositories, one project for test and production, and functions without a login that hold a strong account.

How to fix: Give predefined roles on single resources instead of basic ones. Give each service its own account. Replace key files with Workload Identity Federation, and forbid new keys with an organization policy. Enforce public access prevention for buckets. Delete the default network. Limit API keys to services and sources.`,
  },
  {
    id: "terraform",
    name: "Terraform and infrastructure as code",
    about: "Settings of whole environments in text files, and a state file full of secrets.",
    also: "iac, infrastructure as code, terraform state, cloudformation, opentofu, pulumi, ansible, bicep",
    cwe: [1188, 732, 312],
    refs: [],
    tools: ["check_config", "scan_secrets", "run_scanner", "git_overview"],
    text: `What it is: Files describe networks, machines and rights. One careless line is copied into every environment. And the state file, in which Terraform remembers everything, holds passwords in plain text.

Where it hides: *.tf, modules, *.tfvars, terraform.tfstate, plans kept by the pipeline, and the same ideas in CloudFormation, Bicep, Pulumi and Ansible.

How to test:
1. Let a scanner read the files: check_config, or trivy config . and checkov -d .
2. Read for yourself what it cannot judge: 0.0.0.0/0, "public-read", encrypted = false, publicly_accessible = true, "*" in policies, passwords as texts, and logging or deletion protection that is off.
3. Where is the state?
   grep -rn "backend " --include="*.tf" .
   git log --all --oneline -- "*.tfstate" "*.tfvars"
   Who may read that place, and is it encrypted and versioned?
4. Are modules and providers pinned, and is .terraform.lock.hcl in the repository?
5. Does the pipeline run "plan" for changes by strangers? A plan already runs foreign code (providers, external data) with your logins.
6. Is reality the same as the files? terraform plan -refresh-only only reads.

Real or false alarm: Follow variables and modules to the value that is really used in production. A bucket for a public website may be public. A setting in an example folder is no finding.

Worse together with: a pipeline role that may do everything, one state for all environments, and modules from unknown sources.

How to fix: Put safe defaults into your own modules. Check every change automatically and stop the pipeline when a rule is broken. Keep the state in an encrypted store with locking and few readers. Read passwords from a secret store when they are needed. Pin everything. Let a second person approve the plan before it is applied.`,
  },
  {
    id: "active-directory",
    name: "Active Directory",
    about: "Small settings in a Windows network that add up to a path to the top.",
    also: "ad, windows domain, kerberos, kerberoasting, as-rep roasting, adcs, ldap, ntlm, domain admin, bloodhound",
    cwe: [269, 522, 326],
    refs: [],
    tools: ["read_logs", "linux_run", "check_ports"],
    text: `What it is: In a Windows domain, one weak service password or one wrong right can lead from a normal user to full control. An assessment finds these paths and closes them. It does not have to walk them.

Where it hides: Service accounts with old passwords, accounts without the first Kerberos check, computers trusted for delegation, certificate templates, rights on groups and accounts, shares with passwords in scripts, and administrators who sign in on normal computers.

How to test: Read with a normal account that you were given, and tell the owner beforehand: collectors such as PingCastle or BloodHound are noticed.
1. Accounts whose tickets can be attacked offline:
   Get-ADUser -Filter 'ServicePrincipalName -like "*"' -Properties PasswordLastSet
   Get-ADUser -Filter 'DoesNotRequirePreAuth -eq $true'
2. Delegation without limits: Get-ADComputer -Filter 'TrustedForDelegation -eq $true'
3. Certificate templates that let normal users name another person and sign in with the result: certutil -v -template
4. Rights such as GenericAll or WriteDacl of large groups on accounts, groups and policies.
5. Password rules: Get-ADDefaultDomainPasswordPolicy. Is every computer's local administrator password different (LAPS)?
6. Is signing demanded for SMB and LDAP? Are LLMNR and old NTLM still on?

Real or false alarm: A path counts when each step can be shown by reading a right or a setting. Domain controllers are always trusted for delegation; that is normal. Cracking tickets or reading password stores needs an extra written agreement.

Worse together with: the same local password everywhere, and administrators who are signed in on servers that many people can manage.

How to fix: Use managed service accounts (gMSA). Demand the first Kerberos check and AES. Repair certificate templates. Separate administrators into tiers, with their own computers. Introduce LAPS, signing for SMB and LDAP, and the group Protected Users. Clean up old rights. Watch events 4768, 4769 and 4662.`,
  },
];
