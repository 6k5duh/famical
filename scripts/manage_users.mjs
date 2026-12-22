import readline from 'node:readline';
import { Writable } from 'node:stream';
import {
  SqliteStore,
  USERNAME_PATTERN,
  hashPassword,
  isUniqueConstraintError,
} from '../src/store.ts';

function usage() {
  console.error(
    [
      '사용법:',
      '  node --no-warnings=ExperimentalWarning scripts/manage_users.mjs add-user <username> [--name <표시이름>] [--admin]',
      '  node --no-warnings=ExperimentalWarning scripts/manage_users.mjs reset-password <username>',
    ].join('\n'),
  );
  process.exit(2);
}

function parseArgs(argv) {
  const [command, username, ...rest] = argv;
  if (!command || !username || (command !== 'add-user' && command !== 'reset-password')) {
    usage();
  }
  let name = '';
  let admin = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--admin') {
      admin = true;
    } else if (arg === '--name') {
      if (i + 1 >= rest.length) usage();
      name = rest[++i];
    } else if (arg.startsWith('--name=')) {
      name = arg.slice('--name='.length);
    } else {
      usage();
    }
  }
  return { command, username, name, admin };
}

function promptHidden(prompt) {
  return new Promise((resolve) => {
    let muted = false;
    const output = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) process.stdout.write(chunk, encoding);
        callback();
      },
    });
    const rl = readline.createInterface({
      input: process.stdin,
      output,
      terminal: Boolean(process.stdin.isTTY),
    });
    rl.question(prompt, (answer) => {
      rl.close();
      if (process.stdin.isTTY) process.stdout.write('\n');
      resolve(answer);
    });
    muted = Boolean(process.stdin.isTTY);
  });
}

async function readPassword() {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
    }
    const lines = Buffer.concat(chunks)
      .toString('utf8')
      .replace(/\r\n/g, '\n')
      .split('\n');
    const first = lines[0] ?? '';
    if (lines.length > 1 && lines[1] !== '' && lines[1] !== first) {
      console.error('비밀번호 불일치');
      process.exit(1);
    }
    return first;
  }

  const password = await promptHidden('새 비밀번호 (12자 이상): ');
  const confirm = await promptHidden('비밀번호 확인: ');
  if (password !== confirm) {
    console.error('비밀번호 불일치');
    process.exit(1);
  }
  return password;
}

const { command, username, name, admin } = parseArgs(process.argv.slice(2));
if (!USERNAME_PATTERN.test(username)) {
  console.error('아이디는 영문·숫자·_.- 1~40자');
  process.exit(2);
}

const displayName = (name || username).trim();
if (displayName.length < 1 || displayName.length > 80) {
  console.error('표시 이름은 1~80자');
  process.exit(2);
}

const password = await readPassword();
if (password.length < 12 || password.length > 200) {
  console.error('비밀번호는 12~200자');
  process.exit(2);
}

const env = { ...process.env };
delete env.INITIAL_ADMIN_PASSWORD;
const store = new SqliteStore({ env });

try {
  if (command === 'add-user') {
    try {
      await store.createUserAsync({ username, name: displayName, password, admin });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        console.error('이미 사용 중인 아이디입니다.');
        process.exit(1);
      }
      throw err;
    }
  } else {
    const passwordHash = await hashPassword(password);
    const updated = store.resetUserPasswordByUsername(username, passwordHash);
    if (!updated) {
      console.error('사용자를 찾을 수 없습니다.');
      process.exit(1);
    }
  }
  console.log('완료');
} finally {
  store.close();
}
