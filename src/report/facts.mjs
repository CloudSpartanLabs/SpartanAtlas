// What a reader needs to understand one resource: its key facts (size, IPs, OS,
// SKU...) and every property, with secrets removed.
//
// Secrets: Azure Resource Graph does not normally return secret values, but some
// resource types and tags can carry connection strings, keys or tokens. Every
// property passes through redact() before it is shown anywhere: a value whose
// name or content looks secret is replaced, and only its property path is kept.

import { profileOf } from '../providers/registry.mjs';

export const SECRET_MARK = '[secret: value not shown]';

const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// Property names that hold secret values (compared without case or punctuation).
const SECRET_NAME = /(password|passwd|passphrase|pwd$|secret|token|credential|connectionstring|sastoken|sasurl|sasuri|signature|privatekey|accesskey|accountkey|primarykey|secondarykey|apikey|sharedkey|subscriptionkey|masterkey|authkey|instrumentationkey|clientsecret|^keys$|keymaterial|certificatedata|certificatepassword|pfx|pemdata|cookie|authorization$|authorizationkey|servicekey|customdata|commandtoexecute|protectedsettings|webhook)/;
// Names that look secret but are references or metadata, never the secret itself.
const NOT_SECRET = /(public|keyvaulturi|keyvaultid|vaulturi|keyurl|keyuri|keyid$|keyname$|keysource|keytype|keysize|keyversion|keyexpir|tokenexpir|expiry|expiration|lifetime|enabled$|policy|policies|type$|kind$|count$|length$|version$|state$|status$|required$|rotation|sasexpirationperiod|keycreationtime|keyvaultproperties|partitionkey|rowkey|sortkey)/;
// Values that are secrets whatever their property is called.
// The scheme of a URL is matched from its last letter ("s://", "p2://"): a pattern that
// reads the whole scheme ([a-z][a-z0-9+.-]*://) rescans a long run of letters from every
// position, which is quadratic and hangs on a 3 MB value. From the last letter the answer
// is the same, and what is replaced (the password) is the same.
// Also: credentials inside a URL (scheme://user:password@host), bearer tokens, and
// well-known token prefixes and webhook addresses.
const SECRET_VALUE = /(AccountKey=|SharedAccessKey=|SharedAccessSignature=|Password=|Pwd=|[?&]sig=[A-Za-z0-9%]|-----BEGIN [A-Z ]*PRIVATE KEY-----|^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.|[a-z][0-9+.-]*:\/\/[^\/\s:@]+:[^\/\s@]+@|\bBearer\s+\S{16,}|\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|hooks\.slack\.com\/services\/|\.webhook\.office\.com\/)/i;

// Values that are settings or addresses, not secrets, whatever their property is called:
// on/off states, and plain URLs with no query string (a "Token" endpoint's address).
const HARMLESS_VALUE = /^(enabled|disabled|none|true|false|on|off|yes|no|required|optional|notconfigured|\*)$/i;
// A plain address (no sign-in part, no query string) under a name that says it is an address.
const PLAIN_URL = /^https?:\/\/[^?#\s@]*$/i;
const ADDRESS_NAME = /(url|uri|endpoint|address|host|issuer|authority)$/;
// A single ordinary word, such as the "get" and "list" of a Key Vault access policy.
const PLAIN_WORD = /^[A-Za-z]{1,20}$/;
// The name that says so can be the property's own or the one above it (endpoints.Token).
const ADDRESS_GROUP = /(urls|uris|endpoints|addresses|hosts)$/;
const harmless = (name, v, above) => HARMLESS_VALUE.test(String(v))
  || (PLAIN_URL.test(String(v)) && (ADDRESS_NAME.test(squash(name)) || (typeof above === 'string' && (ADDRESS_NAME.test(squash(above)) || ADDRESS_GROUP.test(squash(above))))));
const isValue = (v) => (typeof v === 'string' && v !== '') || typeof v === 'number';

export function isSecretName(name) {
  const n = squash(name);
  return SECRET_NAME.test(n) && !NOT_SECRET.test(n);
}

const pathText = (path) => path.reduce((s, p) => (typeof p === 'number' ? `${s}[${p}]` : s ? `${s}.${p}` : String(p)), '');

/**
 * Copy `value` with every secret replaced by SECRET_MARK.
 * @returns {{ value: any, secrets: string[] }} secrets: property paths of removed values
 */
export function redact(value, base = []) {
  const secrets = [];
  const hide = (path) => { secrets.push(pathText(path)); return SECRET_MARK; };
  // `under`: the secret-sounding name of the list or object this value sits directly in.
  // Inside protectedSettings everything is withheld, at any depth: Azure defines it
  // as the part of an extension's settings that holds secrets.
  const seal = (v, path) => {
    if (Array.isArray(v)) return v.map((x, i) => seal(x, [...path, i]));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, seal(x, [...path, k])]));
    return v === null || v === '' ? v : hide(path);
  };
  const walk = (v, path, under = null) => {
    const last = path[path.length - 1];
    if (typeof last === 'string' && squash(last) === 'protectedsettings' && v && typeof v === 'object') return seal(v, path);
    // A value under a secret-sounding name is replaced.
    if (typeof last === 'string' && isSecretName(last) && isValue(v) && !harmless(last, v, path[path.length - 2])) return hide(path);
    if (typeof v === 'string' && SECRET_VALUE.test(v)) return hide(path);
    // A value directly inside a list or object with a secret-sounding name (keys: [...],
    // secrets: { db: ... }) is replaced too, unless it is a single ordinary word: an
    // access policy's permissions.secrets lists "get" and "list". A VM's osProfile.secrets
    // lists Key Vault references, which are objects, so they are opened and checked.
    if (under && isValue(v) && !(typeof last === 'string' && NOT_SECRET.test(squash(last))) && !PLAIN_WORD.test(String(v)) && !harmless(typeof last === 'string' ? last : under, v)) return hide(path);
    if (Array.isArray(v)) {
      const name = typeof last === 'string' && isSecretName(last) ? last : null;
      return v.map((x, i) => walk(x, [...path, i], name));
    }
    if (v && typeof v === 'object') {
      const name = typeof last === 'string' && isSecretName(last) ? last : null;
      // A { name, value } pair (environment variables, app settings, a secrets list):
      // the value is secret when the pair's name is, or when the list it is in is.
      const label = typeof v.name === 'string' ? v.name : typeof v.key === 'string' ? v.key : null;
      const pairSecret = (label !== null && isSecretName(label)) || under;
      return Object.fromEntries(Object.entries(v).map(([k, x]) => {
        if (pairSecret && squash(k) === 'value' && isValue(x) && !HARMLESS_VALUE.test(String(x))) return [k, hide([...path, k])];
        return [k, walk(x, [...path, k], name)];
      }));
    }
    return v;
  };
  return { value: walk(value, base), secrets };
}

/** Free text (an Azure service's finding text) with anything that looks like a secret replaced. */
export function redactText(text) {
  if (typeof text !== 'string' || !text) return text;
  const PARTS = [
    [/\b(AccountKey|SharedAccessKey|SharedAccessSignature|Password|Pwd)=[^;\s"']+/gi, `$1=${SECRET_MARK}`],
    [/([?&]sig=)[A-Za-z0-9%+/=_-]+/gi, `$1${SECRET_MARK}`],
    [/([a-z][0-9+.-]*:\/\/[^\/\s:@]+:)[^\/\s@]+@/gi, `$1${SECRET_MARK}@`],
    [/\bBearer\s+\S{16,}/gi, `Bearer ${SECRET_MARK}`],
  ];
  let out = text; let rest = text;
  for (const [pattern, to] of PARTS) { out = out.replace(pattern, to); rest = rest.replace(pattern, ' '); }
  // Anything else that looks like a secret has no clear edges, so the whole text goes.
  return SECRET_VALUE.test(rest) ? SECRET_MARK : out;
}

/** Leaf values of an object as [path, value] rows, in document order. */
export function flatten(value, base = []) {
  const rows = [];
  const walk = (v, path) => {
    if (Array.isArray(v)) {
      if (v.length === 0) rows.push([pathText(path), '(none)']);
      else if (v.every((x) => x === null || typeof x !== 'object')) rows.push([pathText(path), v.join(', ')]);
      else v.forEach((x, i) => walk(x, [...path, i]));
    } else if (v && typeof v === 'object') {
      const entries = Object.entries(v);
      if (entries.length === 0) rows.push([pathText(path), '(empty)']);
      for (const [k, x] of entries) walk(x, [...path, k]);
    } else rows.push([pathText(path), v === null ? '(null)' : String(v)]);
  };
  walk(value, base);
  return rows;
}

/**
 * Key facts for one inventory record, as [label, text] pairs. Values pass through
 * redact() first, so a fact never shows a secret. Which properties count as key
 * facts is the provider's knowledge: it comes from the profile (profile.facts).
 */
export function keyFacts(resource, profile) {
  const { byType, common } = profileOf(profile ?? resource).facts;
  const { value: r } = redact(resource);
  const p = r.properties ?? {};
  const rules = [...(byType[String(r.type).toLowerCase()] ?? []), ...common];
  const seen = new Set();
  const out = [];
  for (const [label, fn] of rules) {
    if (seen.has(label)) continue;
    let v;
    try { v = fn(r, p); } catch { v = undefined; }
    if (v === undefined || v === null || v === '') continue;
    // A generic fact that repeats a type-specific one (a disk's SKU) adds nothing.
    if (common.some(([l]) => l === label) && out.some(([, x]) => String(v).startsWith(x))) continue;
    seen.add(label);
    out.push([label, String(v)]);
  }
  const tags = r.tags && Object.keys(r.tags).length ? Object.entries(r.tags).map(([k, v]) => `${k}=${v}`).join(', ') : null;
  if (tags) out.push(['Tags', tags]);
  return out;
}

/** The fact worth showing under a resource's name on a diagram, if any. */
export function headlineFact(resource, profile) {
  const { headline, headlineStrip, headlineUnits } = profileOf(profile ?? resource).facts;
  const pick = headline[String(resource.type).toLowerCase()];
  if (!pick) return null;
  const facts = new Map(keyFacts(resource, profile));
  const label = pick.find((l) => facts.has(l));
  if (!label) return null;
  let v = headlineStrip ? facts.get(label).replace(headlineStrip, '') : facts.get(label);
  if (headlineUnits[label]) v = `${v} ${headlineUnits[label]}`;
  return v.length > 28 ? v.slice(0, 27) + '…' : v;
}
