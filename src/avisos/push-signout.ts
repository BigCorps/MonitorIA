/** Cleanup is best effort, but account signout is never blocked by SDK/network availability. */
export async function finishPushSignout(revoke: () => Promise<void>, submit: () => void, timeoutMs = 3000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([revoke(), new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
  } catch {
    // Backend/native revocation was attempted. Failure is not a revocation receipt;
    // dispatch still revalidates the live Auth session/device/membership.
  } finally {
    if (timer) clearTimeout(timer);
    submit();
  }
}
