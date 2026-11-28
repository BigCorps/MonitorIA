export function isConfirmedClipAckV109(ack: any, request: {requestId: string; assetId: string}): boolean {
  return ack?.ok === true && ack.retryScheduled !== true && ack.integrityRejected !== true &&
    ack.requestId === request.requestId && ack.assetId === request.assetId;
}
