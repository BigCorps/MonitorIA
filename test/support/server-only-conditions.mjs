// These tests execute server handlers in plain Node. Select the actual
// server-only package's server entry point without changing React's conditions.
export function resolve(specifier, context, nextResolve) {
  if (specifier !== "server-only") return nextResolve(specifier, context);
  return nextResolve(specifier, {
    ...context,
    conditions: [...context.conditions, "react-server"],
  });
}
