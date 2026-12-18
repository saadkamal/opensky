// Only a local target check can end a turn this way. Provider errors, even
// with identical wording, and a person taking over keep their usual path.
class TargetError extends Error {}

function recoverTarget(client, error) {
  if (
    !(error instanceof TargetError) ||
    client.closed ||
    !client.voiceActive?.(client)
  )
    return false;
  if (client.discardTarget) {
    if (!client.discardTarget()) return false;
  } else client.interrupt();
  client.targetPaused(error.message);
  return true;
}

module.exports = { TargetError, recoverTarget };
