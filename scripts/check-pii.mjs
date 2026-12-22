#!/usr/bin/env node
/**
 * 发布前隐私与硬编码路径自检（npm run check:pii）。
 * 扫描所有将被打进 npm 包的文件，拦截本机绝对路径、私人用户名、常见密钥与运行时数据。
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TARGETS = ['server.mjs', 'cordis.patch.yml', 'package.json', 'README.md', 'CHANGELOG.md', 'src', 'public'];

const RULES = [
  { name: 'macOS 本机绝对路径', re: /\/Users\/[a-zA-Z0-9._-]+\// },
  { name: 'Windows 本机绝对路径', re: /C:\\Users\\[a-zA-Z0-9._-]+\\/i },
  { name: '疑似 OpenAI/Anthropic API Key', re: /\bsk-[a-zA-Z0-9_-]{20,}\b/ },
  { name: '疑似 GitHub Token', re: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
];

async function walk(entry, out) {
  const full = join(root, entry);
  let info;
  try { info = await stat(full); } catch { return; }
  if (info.isFile()) { out.push(full); return; }
  if (info.isDirectory()) {
    for (const name of await readdir(full)) {
      await walk(join(entry, name), out);
    }
  }
}

const files = [];
for (const t of TARGETS) await walk(t, files);

let issues = 0;
for (const file of files) {
  const rel = relative(root, file);
  const content = await readFile(file, 'utf8');
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const rule of RULES) {
      if (rule.re.test(lines[i])) {
        console.error(`[PII/LEAK] ${rel}:${i + 1} 命中「${rule.name}」: ${lines[i].trim().slice(0, 120)}`);
        issues++;
      }
    }
  }
}

if (issues > 0) {
  console.error(`\n检查未通过：共发现 ${issues} 处敏感或本机路径问题，已阻止打包发布。`);
  process.exit(1);
}
console.log(`check:pii 通过：已扫描 ${files.length} 个发布文件，未发现本机绝对路径或敏感信息。`);
