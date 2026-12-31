import { posix } from 'path';

const SECRET_EXACT_NAMES = new Set([
  '.env',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.pgpass',
  '.htpasswd',
  'kubeconfig',
]);
const SECRET_WARN_NAMES = new Set(['.npmrc', 'credentials.json', 'secrets.json', 'secrets.yml', 'secrets.yaml']);
/** Files whose name says little without their folder. */
const SECRET_PATH_RE = /(?:^|\/)(?:\.aws\/credentials|\.kube\/config|\.docker\/config\.json)$/i;
/** Key files that Google Cloud and Firebase hand out, and Terraform state, which holds passwords in plain text. */
const SECRET_FILE_RE = /(?:service[-_]?account.*|firebase-adminsdk.*)\.json$|\.tfstate(?:\.backup)?$/i;
/** Public halves of key pairs, and the debug key that every Android SDK creates with the same password. */
const PUBLIC_KEY_RE = /\.pub$|^debug\.keystore$/i;
const SECRET_EXT_RE = /\.(?:key|p12|pfx|ppk|keystore|jks|kdbx)$/i;
const SECRET_WARN_EXT_RE = /\.pem$/i;
const SECRET_ID_KEY_RE = /(?:^|[_.-])id_(?:rsa|dsa|ecdsa|ed25519)(?:$|[_.-])/i;
const ENV_SAFE_EXAMPLE_RE = /^\.env(?:\.[^.]+)*\.(?:example|sample|template|dist|defaults|schema)$/i;
const TEST_FIXTURE_RE =
  /(?:^|\/)(?:tests?|__tests__|testing|test[-_]?data|testcerts?|specs?|fixtures?|mocks?|__mocks__|examples?|samples?|demos?)\//i;
const EXAMPLE_FILE_RE =
  /(?:^|\/)(?:docs?|vendor|node_modules|third[-_]?party)\/|(?:^|\/)[^/]*test[-_]?data\.[^/]+$|(?:^|\/)[^/]*(?:[._-](?:tests?|spec|mock|example|sample)\.[^/]+|\.(?:md|mdx|rst|adoc|snap|template|example|sample))$|(?:^|\/)test_[^/]*$|tests?\.(?:java|kt|cs|php|swift)$/i;

/** Whether a file is there to test or to show something, or is somebody else's, so that keys in it are not your secrets. */
export function isExampleFile(filePath: string): boolean {
  return TEST_FIXTURE_RE.test(filePath) || EXAMPLE_FILE_RE.test(filePath);
}

export type SecretSeverity = 'error' | 'warn' | 'info';

/** Files of these types can also hold a public key or a certificate, which only their content tells. */
export function mayBePublicKey(filePath: string): boolean {
  return /\.(?:key|pem)$/i.test(filePath);
}

/** Whether a key file holds only parts that are meant to be shared. */
export function isPublicKeyText(text: string): boolean {
  const kinds = Array.from(text.matchAll(/^\s*-----BEGIN ([A-Z0-9 ]+)-----/gm), (match) => match[1]);
  return kinds.length > 0 && kinds.every((kind) => /^(?:.+ )?PUBLIC KEY(?: BLOCK)?$|CERTIFICATE$/.test(kind));
}

export function classifySecretPath(filePath: string): SecretSeverity | null {
  const name = posix.basename(filePath).toLowerCase();
  if (name === '.env.d.ts' || ENV_SAFE_EXAMPLE_RE.test(name) || PUBLIC_KEY_RE.test(name)) return null;

  let severity: 'error' | 'warn' | null = null;
  if (
    SECRET_EXACT_NAMES.has(name) ||
    name.startsWith('.env.') ||
    name.endsWith('.env') ||
    SECRET_ID_KEY_RE.test(name) ||
    SECRET_PATH_RE.test(filePath) ||
    SECRET_FILE_RE.test(name)
  ) {
    severity = 'error';
  } else if (SECRET_EXT_RE.test(name)) {
    severity = 'error';
  } else if (SECRET_WARN_NAMES.has(name) || SECRET_WARN_EXT_RE.test(name)) {
    severity = 'warn';
  }

  if (!severity) return null;
  if (TEST_FIXTURE_RE.test(filePath)) return 'info';
  return severity;
}

export function isSecretLikePath(filePath: string): boolean {
  return classifySecretPath(filePath) !== null;
}
