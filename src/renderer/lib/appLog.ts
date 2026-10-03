export function logAppError(message: string, detail?: unknown) {
  const raw =
    detail === undefined
      ? undefined
      : typeof detail === 'string'
        ? detail
        : JSON.stringify(detail)
  console.error(message, detail ?? '')
  void window.api?.debug?.logError?.(message, raw)
}
