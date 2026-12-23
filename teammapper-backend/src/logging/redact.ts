const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi
const DATA_URL = /data:[\w.+-]+\/[\w.+-]+(?:;[\w=.+-]+)*,[^\s"')]*/gi
const SENSITIVE_KEY =
  /secret|password|token|authorization|cookie|adminId|externalId/i
const REDACTED = '[redacted]'
const MAX_LENGTH = 8000

/**
 * Removes every UUID, which covers map ids, admin ids and modification secrets,
 * the given secrets and the content of data URLs. Cuts very long text.
 */
export const redactText = (text: string, secrets: string[] = []): string => {
  const redacted = secrets
    .reduce((result, secret) => result.split(secret).join(REDACTED), text)
    .replace(DATA_URL, '[data URL]')
    .replace(UUID, REDACTED)
  if (redacted.length <= MAX_LENGTH) return redacted
  return `${redacted.slice(0, MAX_LENGTH)}... [${redacted.length - MAX_LENGTH} more characters]`
}

const isPlainObject = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const describe = (value: object): string =>
  Array.isArray(value)
    ? `[Array(${value.length})]`
    : `[${value.constructor?.name ?? 'Object'}]`

const redactField = (
  key: string,
  value: unknown,
  secrets: string[]
): unknown => {
  if (SENSITIVE_KEY.test(key)) return REDACTED
  if (typeof value === 'object' && value !== null && isPlainObject(value)) {
    return '[Object]'
  }
  return redactLogValue(value, secrets)
}

/**
 * Makes any logged value safe to print. An error keeps its stack and loses its
 * other fields, such as the SQL parameters of a failed query. A plain object
 * keeps its top-level fields. Every other object shrinks to its type name.
 */
export const redactLogValue = (
  value: unknown,
  secrets: string[] = []
): unknown => {
  if (typeof value === 'string') return redactText(value, secrets)
  if (value instanceof Error) {
    return redactText(value.stack ?? `${value.name}: ${value.message}`, secrets)
  }
  // Nest calls a logged function and prints what it returns.
  if (typeof value === 'function') return `[Function ${value.name}]`
  if (typeof value !== 'object' || value === null) return value
  if (!isPlainObject(value)) return describe(value)
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      redactField(key, field, secrets),
    ])
  )
}
