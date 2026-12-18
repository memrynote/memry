const { spawn } = require('node:child_process')
const fs = require('node:fs')
const [action, port, mode] = process.argv.slice(2)
if (action === 'fork') {
  spawn(process.execPath, [__filename, 'watch', port, mode], {
    detached: true,
    stdio: 'ignore'
  }).unref()
} else {
  const home = process.env.HOME
  setTimeout(() => process.exit(97), 12000)
  const timer = setInterval(() => {
    if (
      process.ppid !== 1 ||
      !fs.existsSync(home + '/terms') ||
      !fs
        .readFileSync(home + '/terms', 'utf8')
        .split('\n')
        .includes(port)
    )
      return
    clearInterval(timer)
    setTimeout(() => {
      fs.appendFileSync(home + '/adopted', port + '\n')
      process.exit(mode === 'adopt17' ? 17 : 0)
    }, 350)
  }, 25)
}
