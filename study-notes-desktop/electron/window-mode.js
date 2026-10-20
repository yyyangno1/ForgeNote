// Only the validated, non-packaged test entry may request a background window.
// An environment variable alone can never hide the user's packaged application.
function backgroundTestMode({ isPackaged, nodeEnv, isolatedTest }) {
  return isPackaged === false && nodeEnv === 'test' && isolatedTest === true
}
module.exports = { backgroundTestMode }
