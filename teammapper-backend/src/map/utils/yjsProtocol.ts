import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import {
  YJS_SECRET_SUBPROTOCOL_PREFIX,
  YJS_SUBPROTOCOL,
} from '@teammapper/shared'

// Message types matching y-websocket client protocol
export const MESSAGE_SYNC = 0
export const MESSAGE_AWARENESS = 1

// WebSocket close codes (4000-4999 private-use range per RFC 6455)
export const WS_CLOSE_MISSING_PARAM = 4000
export const WS_CLOSE_MAP_DELETED = 4001
export const WS_CLOSE_MAP_NOT_FOUND = 4004
export const WS_CLOSE_INTERNAL_ERROR = 4500
export const WS_CLOSE_SERVER_SHUTDOWN = 1001

// Heartbeat interval for zombie connection detection (ms)
export const HEARTBEAT_INTERVAL_MS = 30_000

// Connection setup timeout (ms) — slow DB responses close with 1013
export const CONNECTION_SETUP_TIMEOUT_MS = 10_000

// Standard WebSocket close code: Try Again Later (RFC 6455)
export const WS_CLOSE_TRY_AGAIN = 1013

// Standard WebSocket close code: Policy Violation (RFC 6455). The gateway
// closes a sender over a message budget with it, and the client retries.
export const WS_CLOSE_POLICY_VIOLATION = 1008

export interface ConnectionMeta {
  mapId: string
  writable: boolean
  awarenessClientIds: Set<number>
  isAlive: boolean
  ip: string
}

// Encodes a SyncStep1 message for initial doc state exchange
export const encodeSyncStep1Message = (doc: Y.Doc): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  syncProtocol.writeSyncStep1(encoder, doc)
  return encoding.toUint8Array(encoder)
}

// Encodes a SyncStep2 message (full doc state) for immediate client hydration.
// Called without a client state vector, so it encodes the entire doc — not a
// diff. This is intentional: see setupSync() in yjs-gateway for rationale.
export const encodeSyncStep2Message = (doc: Y.Doc): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  syncProtocol.writeSyncStep2(encoder, doc)
  return encoding.toUint8Array(encoder)
}

// Encodes a sync update message for broadcasting doc changes
export const encodeSyncUpdateMessage = (update: Uint8Array): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  syncProtocol.writeUpdate(encoder, update)
  return encoding.toUint8Array(encoder)
}

// Encodes an awareness update message for broadcasting presence
export const encodeAwarenessMessage = (
  awareness: awarenessProtocol.Awareness,
  clients: number[]
): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
  encoding.writeVarUint8Array(
    encoder,
    awarenessProtocol.encodeAwarenessUpdate(awareness, clients)
  )
  return encoding.toUint8Array(encoder)
}

// For read-only clients: process SyncStep1 (state request), drop writes
export const processReadOnlySyncMessage = (
  decoder: decoding.Decoder,
  encoder: encoding.Encoder,
  doc: Y.Doc
): void => {
  const syncMsgType = decoding.readVarUint(decoder)
  if (syncMsgType === syncProtocol.messageYjsSyncStep1) {
    syncProtocol.readSyncStep1(decoder, encoder, doc)
  }
  // Drop SyncStep2 and Update messages from read-only clients
}

// Extracts awareness clientIds from a raw awareness update binary
export const parseAwarenessClientIds = (update: Uint8Array): number[] => {
  const clientIds: number[] = []
  const decoder = decoding.createDecoder(update)
  const len = decoding.readVarUint(decoder)
  for (let i = 0; i < len; i++) {
    clientIds.push(decoding.readVarUint(decoder))
    // Skip remaining fields (clock + state)
    decoding.readVarUint(decoder)
    decoding.readVarString(decoder)
  }
  return clientIds
}

// Extracts the pathname from a potentially relative URL
export const extractPathname = (url: string | undefined): string => {
  if (!url) return ''
  try {
    return new URL(url, 'http://localhost').pathname
  } catch {
    return ''
  }
}

// Reads the map id from the WebSocket URL, as the `mapId` query param
// (/yjs?mapId=<id>) or as the path segment y-websocket appends (/yjs/<id>).
// The modification secret arrives as a subprotocol (see
// `parseSecretSubprotocol`), and the gateway ignores a `secret` query param.
// Returns the id in lower case, as Postgres stores it. Postgres matches a uuid
// in any case, but the gateway keys the loaded maps by this string, so another
// spelling would load a second copy of the map, and saving that copy would
// overwrite the edits made in the first.
export const parseMapId = (url: string | undefined): string | null => {
  if (!url) return null
  try {
    const parsed = new URL(url, 'http://localhost')
    const pathParts = parsed.pathname.split('/').filter(Boolean)
    const mapId =
      parsed.searchParams.get('mapId') ??
      (pathParts.length >= 2 ? pathParts[1] : null)
    return mapId?.toLowerCase() ?? null
  } catch {
    return null
  }
}

// Selects the Yjs subprotocol and skips the secret one, so the handshake
// response carries no modification secret
export const selectSubprotocol = (protocols: Set<string>): string | false =>
  protocols.has(YJS_SUBPROTOCOL) ? YJS_SUBPROTOCOL : false

// Lists the subprotocols a `Sec-WebSocket-Protocol` header offers
const offeredSubprotocols = (header: string | undefined): string[] =>
  header ? header.split(',').map((protocol) => protocol.trim()) : []

// Whether the client offers the current Yjs subprotocol. A client that
// offers another version, or none, runs an older frontend that cannot read
// the map data this server writes, and the gateway refuses its upgrade with
// HTTP 426
export const offersCurrentSubprotocol = (header: string | undefined): boolean =>
  offeredSubprotocols(header).includes(YJS_SUBPROTOCOL)

// Reads the modification secret from an offered subprotocol
// `teammapper.secret.<secret>` in a `Sec-WebSocket-Protocol` header
export const parseSecretSubprotocol = (
  header: string | undefined
): string | null => {
  const offer = offeredSubprotocols(header).find((protocol) =>
    protocol.startsWith(YJS_SECRET_SUBPROTOCOL_PREFIX)
  )
  const secret = offer?.slice(YJS_SECRET_SUBPROTOCOL_PREFIX.length)
  return secret ? secret : null
}

// Checks write access: writable if map has no secret, or secret matches
export const checkWriteAccess = (
  modificationSecret: string | null,
  givenSecret: string | null
): boolean => {
  if (!modificationSecret) return true
  return givenSecret === modificationSecret
}

// Converts ws message data to Uint8Array
export const toUint8Array = (
  data: Buffer | ArrayBuffer | Buffer[]
): Uint8Array => {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data))
  return new Uint8Array(data)
}
