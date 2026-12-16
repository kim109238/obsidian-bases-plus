'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const WANTED = ['app.css', 'app.js', 'enhance.js'];
const OUT_DIR = path.join(__dirname, '.assets');

function defaultAsarPath() {
	const dir = path.join(os.homedir(), 'Library', 'Application Support', 'obsidian');
	const files = fs
		.readdirSync(dir)
		.filter((name) => /^obsidian-.*\.asar$/.test(name))
		.sort();

	if (files.length === 0) throw new Error(`설치본 asar 을 못 찾았다: ${dir}`);

	return path.join(dir, files[files.length - 1]);
}

function extract(asarPath) {
	const fd = fs.openSync(asarPath, 'r');
	const head = Buffer.alloc(16);
	fs.readSync(fd, head, 0, 16, 0);

	const headerSize = head.readUInt32LE(12);
	const headerBuf = Buffer.alloc(headerSize);
	fs.readSync(fd, headerBuf, 0, headerSize, 16);

	const header = JSON.parse(headerBuf.toString('utf8').replace(/\0+$/, ''));
	const base = 16 + Math.ceil(headerSize / 4) * 4;

	fs.mkdirSync(OUT_DIR, { recursive: true });

	for (const name of WANTED) {
		const entry = header.files[name];
		if (!entry) {
			console.log(`  건너뜀 ${name} (asar 에 없음)`);
			continue;
		}

		const buf = Buffer.alloc(Number(entry.size));
		fs.readSync(fd, buf, 0, Number(entry.size), base + Number(entry.offset));
		fs.writeFileSync(path.join(OUT_DIR, name), buf);
		console.log(`  ${name} ${entry.size} 바이트`);
	}

	fs.closeSync(fd);
	fs.writeFileSync(path.join(OUT_DIR, 'SOURCE.txt'), `${path.basename(asarPath)}\n`);
}

const asarPath = process.argv[2] || defaultAsarPath();
console.log('추출:', asarPath, '→', OUT_DIR);
extract(asarPath);
