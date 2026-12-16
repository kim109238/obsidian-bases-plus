'use strict';
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ASSETS, assetsDirOf, buildPage } = require('./page.cjs');
const { scenarios } = require('./scenarios.cjs');

const started = Date.now();
const args = process.argv.slice(2);
const option = (name) => {
	const hit = args.find((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));
	if (!hit) return null;
	return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
};

const pluginDir = path.resolve(option('plugin') || path.join(__dirname, '..', '..'));
const only = typeof option('only') === 'string' ? option('only').split(',') : null;
const keep = option('keep') === true;
const shots = option('shots') === true;

function fail(message) {
	console.error(`\n실브라우저 검증을 시작하지 못했다 — ${message}`);
	process.exit(1);
}

function checkBundle() {
	const bundle = path.join(pluginDir, 'main.js');
	if (!fs.existsSync(bundle)) fail(`번들이 없다: ${bundle}\n  먼저 plugin 폴더에서 \`npm run build\` 를 돌린다.`);

	const built = fs.statSync(bundle).mtimeMs;
	const stale = [];
	const walk = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (fs.statSync(full).mtimeMs > built) stale.push(path.relative(pluginDir, full));
		}
	};
	walk(path.join(pluginDir, 'src'));
	if (stale.length > 0) fail(`번들이 src 보다 오래됐다(${stale.slice(0, 3).join(', ')}${stale.length > 3 ? ' …' : ''}).\n  \`npm run build\` 뒤에 다시 돌린다.`);
}

function checkAssets() {
	const dir = assetsDirOf(pluginDir);
	const missing = ASSETS.filter((name) => !fs.existsSync(path.join(dir, name)));
	if (missing.length > 0) {
		fail(`설치본 자산이 없다: ${missing.join(', ')} (${dir})\n  옵시디언이 설치된 머신에서 \`npm run preview:assets\` 를 돌린다(리포에는 넣지 않는 옵시디언 저작물이다).`);
	}

	const source = path.join(dir, 'SOURCE.txt');
	return fs.existsSync(source) ? fs.readFileSync(source, 'utf8').trim() : '버전 기록 없음 — preview:assets 를 다시 돌리면 남는다';
}

function findChrome() {
	if (process.env.CHROME) {
		if (!fs.existsSync(process.env.CHROME)) fail(`CHROME 이 가리키는 파일이 없다: ${process.env.CHROME}`);
		return { exe: process.env.CHROME, shell: /headless[-_]shell/.test(process.env.CHROME) };
	}

	const caches = [
		path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
		path.join(os.homedir(), '.cache', 'ms-playwright'),
		path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright'),
	].filter((dir) => fs.existsSync(dir));

	const kinds = [
		{
			prefix: 'chromium_headless_shell-',
			shell: true,
			exes: [
				['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
				['chrome-headless-shell-mac', 'chrome-headless-shell'],
				['chrome-headless-shell-linux64', 'chrome-headless-shell'],
				['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
			],
		},
		{
			prefix: 'chromium-',
			shell: false,
			exes: [
				['chrome-mac-arm64', path.join('Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')],
				['chrome-mac', path.join('Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')],
				['chrome-linux64', 'chrome'],
				['chrome-win64', 'chrome.exe'],
			],
		},
	];

	for (const kind of kinds) {
		for (const cache of caches) {
			const builds = fs.readdirSync(cache).filter((name) => name.startsWith(kind.prefix)).sort().reverse();
			for (const build of builds) {
				for (const [dir, exe] of kind.exes) {
					const full = path.join(cache, build, dir, exe);
					if (fs.existsSync(full)) return { exe: full, shell: kind.shell };
				}
			}
		}
	}

	return fail(
		'브라우저를 못 찾았다.\n' +
			'  설치: `npx playwright install --only-shell chromium` (chrome-headless-shell 만 받는다)\n' +
			'  또는 CHROME=<크로미움 실행 파일> 로 직접 정한다.'
	);
}

function launch(chrome, workDir) {
	const profile = path.join(workDir, 'profile');
	const flags = [
		'--remote-debugging-port=0',
		`--user-data-dir=${profile}`,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-gpu',
		'--allow-file-access-from-files',
	];
	if (!chrome.shell) flags.push('--headless=new');
	if (process.platform === 'linux') flags.push('--no-sandbox');

	const child = cp.spawn(chrome.exe, [...flags, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });

	return new Promise((resolve, reject) => {
		let seen = '';
		const timer = setTimeout(() => reject(new Error('브라우저가 20초 안에 디버깅 주소를 내지 않았다:\n' + seen.slice(-800))), 20000);
		child.stderr.on('data', (chunk) => {
			seen += chunk.toString();
			const match = /DevTools listening on (ws:\/\/\S+)/.exec(seen);
			if (!match) return;
			clearTimeout(timer);
			resolve({ child, port: new URL(match[1]).port });
		});
		child.on('exit', (code) => {
			clearTimeout(timer);
			reject(new Error(`브라우저가 바로 끝났다(종료 코드 ${code}):\n` + seen.slice(-800)));
		});
	});
}

async function connect(port) {
	for (let i = 0; i < 50; i++) {
		try {
			const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
			const page = list.find((target) => target.type === 'page');
			if (page) return page.webSocketDebuggerUrl;
		} catch (error) {
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error('페이지 대상을 못 찾았다');
}

function cdpClient(url) {
	const ws = new WebSocket(url);
	let seq = 0;
	const pending = new Map();
	const waiters = [];

	ws.addEventListener('message', (msg) => {
		const data = JSON.parse(msg.data);
		if (data.id && pending.has(data.id)) {
			const { resolve, reject, method, timer } = pending.get(data.id);
			clearTimeout(timer);
			pending.delete(data.id);
			if (data.error) reject(new Error(`${method}: ${data.error.message}`));
			else resolve(data.result);
			return;
		}
		if (!data.method) return;
		for (let i = waiters.length - 1; i >= 0; i--) {
			if (waiters[i].method !== data.method) continue;
			waiters[i].resolve(data.params);
			waiters.splice(i, 1);
		}
	});

	return {
		opened: new Promise((resolve, reject) => {
			ws.addEventListener('open', resolve);
			ws.addEventListener('error', () => reject(new Error('CDP 연결 실패')));
		}),
		send(method, params) {
			const id = ++seq;
			ws.send(JSON.stringify({ id, method, params: params || {} }));
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					pending.delete(id);
					reject(new Error(`${method}: 10초 안에 응답이 없다`));
				}, 10000);
				pending.set(id, { resolve, reject, method, timer });
			});
		},
		waitEvent(method, ms) {
			return new Promise((resolve) => {
				const waiter = { method, resolve: () => {} };
				const timer = setTimeout(() => {
					waiters.splice(waiters.indexOf(waiter), 1);
					resolve(null);
				}, ms);
				waiter.resolve = (params) => {
					clearTimeout(timer);
					resolve(params);
				};
				waiters.push(waiter);
			});
		},
		close() { ws.close(); },
	};
}

function waitExit(child) {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, 5000);
		child.once('exit', () => {
			clearTimeout(timer);
			resolve();
		});
	});
}

async function main() {
	checkBundle();
	const assetVersion = checkAssets();
	const chrome = findChrome();

	const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bases-plus-realbrowser-'));
	const pageFile = path.join(workDir, 'page.html');
	fs.writeFileSync(pageFile, buildPage(pluginDir));

	const { child, port } = await launch(chrome, workDir);
	const cdp = cdpClient(await connect(port));
	await cdp.opened;

	let pass = 0;
	const failures = [];
	let current = '';

	try {
		await cdp.send('Page.enable');
		await cdp.send('Runtime.enable');
		await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
		const version = await cdp.send('Browser.getVersion');

		console.log('실브라우저 검증');
		console.log(`  브라우저 ${version.product} · 자산 ${assetVersion}`);
		console.log(`  대상 ${pluginDir}`);

		const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		const evaluate = async (expression) => {
			const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
			if (res.exceptionDetails) throw new Error('페이지 예외: ' + JSON.stringify(res.exceptionDetails).slice(0, 600));
			return res.result.value;
		};
		const mouse = (type, x, y, extra) =>
			cdp.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', clickCount: 1, pointerType: 'mouse' }, extra || {}));

		const t = {
			send: cdp.send,
			waitEvent: cdp.waitEvent,
			evaluate,
			mouse,
			sleep,
			async glide(from, to, steps, buttons) {
				for (let i = 1; i <= steps; i++) {
					await mouse('mouseMoved', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, { buttons });
					await sleep(16);
				}
			},
			async load() {
				await cdp.send('Page.navigate', { url: 'file://' + pageFile });
				for (let i = 0; i < 50; i++) {
					await sleep(100);
					try {
						if (await evaluate('window.__ready === true')) return;
					} catch (error) {
					}
				}
				throw new Error('페이지가 준비되지 않았다(번들 로드 실패일 수 있다)');
			},
			async shot(label) {
				if (!shots) return;
				const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
				fs.writeFileSync(path.join(workDir, `${current}-${label}.png`), Buffer.from(res.data, 'base64'));
			},
			check(name, condition, detail) {
				if (condition) {
					pass++;
					console.log(`  ok   ${name}`);
				} else {
					failures.push(`[${current}] ${name}`);
					console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
				}
			},
		};

		for (const scenario of scenarios) {
			if (only && only.indexOf(scenario.name) === -1) continue;
			current = scenario.name;
			console.log(`\n[${scenario.name}] ${scenario.title}`);
			try {
				await scenario.run(t);
			} catch (error) {
				failures.push(`[${scenario.name}] 예외`);
				console.log(`  FAIL 예외 — ${error.message}`);
				await cdp.send('Input.setInterceptDrags', { enabled: false }).catch(() => {});
			}
		}
	} finally {
		cdp.close();
		child.kill();
	}

	const seconds = ((Date.now() - started) / 1000).toFixed(1);
	console.log(`\n결과 — 통과 ${pass} / 실패 ${failures.length} (${seconds}초)`);
	failures.forEach((name) => console.log('  - ' + name));

	await waitExit(child);
	if (failures.length > 0 || keep) {
		fs.rmSync(path.join(workDir, 'profile'), { recursive: true, force: true });
		console.log(`  산출물: ${workDir}`);
	} else {
		fs.rmSync(workDir, { recursive: true, force: true });
	}

	process.exit(failures.length > 0 ? 1 : 0);
}

main().catch((error) => {
	console.error('\n실브라우저 검증이 중간에 멈췄다 —', error.message);
	process.exit(1);
});
