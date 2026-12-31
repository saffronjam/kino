import type { ErrorData } from 'hls.js'
import reasons from './player-errors.json'

export type Failure = { code?: string; fatal: boolean; http_status?: number }

export function errorReason(kind: string, code: unknown): string | undefined {
  const codes: Record<string, string> | undefined =
    kind.startsWith('av_') && kind.endsWith('_error')
      ? reasons.av
      : kind === 'hls_error'
        ? reasons.hls
        : kind === 'player_error'
          ? reasons.media
          : undefined
  return codes && typeof code === 'string' && Object.prototype.hasOwnProperty.call(codes, code)
    ? codes[code]
    : undefined
}

// Never include native messages, request URLs, response bodies or exception text.
export function mediaFailure(error: Pick<MediaError, 'code'> | null, rejection?: unknown): Failure {
  const code = error
    ? [
        undefined,
        'MEDIA_ERR_ABORTED',
        'MEDIA_ERR_NETWORK',
        'MEDIA_ERR_DECODE',
        'MEDIA_ERR_SRC_NOT_SUPPORTED',
      ][error.code]
    : rejection instanceof Error
      ? rejection.name
      : undefined
  return { code: errorReason('player_error', code) ? code : undefined, fatal: true }
}

export function hlsFailure({
  details,
  type,
  fatal,
  response,
}: Pick<ErrorData, 'details' | 'type' | 'fatal' | 'response'>): Failure {
  const code = errorReason('hls_error', details) ? details : type
  const status = response?.code
  return {
    code: errorReason('hls_error', code) ? code : undefined,
    fatal,
    http_status: status && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
  }
}
