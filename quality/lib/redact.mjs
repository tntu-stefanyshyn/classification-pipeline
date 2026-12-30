import os from 'node:os';

import { root } from './options.mjs';

const JWT = /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}\b/g;
const BEARER = /\b(Bearer\s+)[^\s"'\\]+/gi;
// The last part has letters only, unlike the version in `package@1.0.0`.
const EMAIL = /[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}\b/gi;
const HOME_PATH = /(\/home\/|\/Users\/|[A-Za-z]:\\{1,2}Users\\{1,2})[^/\\\s"':]+/g;
/** Addresses of the synthetic accounts and the placeholders of documentation. */
const SAFE_EMAIL = /@(?:[\w-]+\.)*example\.(?:test|com|org)$/i;

const secrets = new Set();

/** Registers a value (token, password) that must never reach a result file. */
export const addSecret = (...values) =>
  values.forEach((value) => value && value.length >= 6 && secrets.add(value));

const machineNames = () => {
  const name = os.hostname();
  // A short generic name would also match ordinary words.
  return name.length >= 5 && name !== 'localhost' ? [name] : [];
};

const replaceAll = (text, value, replacement) => text.split(value).join(replacement);

export const redact = (text) => {
  let result = text;
  for (const secret of secrets) result = replaceAll(result, secret, '<secret>');
  result = result.replace(BEARER, '$1<secret>').replace(JWT, '<secret>');
  const repository = root.replace(/[\\/]$/, '');
  for (const value of new Set([repository, repository.replaceAll('\\', '\\\\')])) {
    result = replaceAll(result, value, '<repo>');
  }
  result = result.replace(HOME_PATH, '$1<user>');
  for (const name of machineNames()) result = replaceAll(result, name, '<host>');
  return result.replace(EMAIL, (email) => (SAFE_EMAIL.test(email) ? email : '<email>'));
};

/** What `redact` would still change: used to verify files that other tools or machines wrote. */
export const findSensitive = (text) => redact(text) !== text;
