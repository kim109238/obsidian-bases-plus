'use strict';
/**
 * 실브라우저 검증 페이지 한 장을 짓는다 — 우리 번들(main.js)을 **실물 DOM** 위에 올린다.
 *
 * 싣는 차례가 실물 로드 순서다(명시도 다툼이 그대로 재현된다):
 *   설치본 app.css → 우리 styles.css → 설치본 enhance.js(실물 DOM 확장) → 스텁(`obsidian` 모듈) → boot.js → 번들
 *
 * 설치본 저작물(app.css·enhance.js)은 리포에 없다 — `npm run preview:assets` 가 `test/preview/.assets/` 로 뽑는다.
 * 스텁과 번들은 CommonJS 라 페이지 안의 작은 `require` 로 잇는다.
 */
const fs = require('fs');
const path = require('path');

/** 페이지에 필요한 설치본 자산. 없으면 run.cjs 가 무엇을 돌려야 하는지 알리고 실패로 끝낸다. */
const ASSETS = ['app.css', 'enhance.js'];

function assetsDirOf(pluginDir) {
	return path.join(pluginDir, 'test', 'preview', '.assets');
}

/** `</script` 가 문자열 안에 있으면 인라인 스크립트가 거기서 끊긴다. */
const escapeScript = (source) => source.replace(/<\/script/gi, '<\\/script');

function buildPage(pluginDir) {
	const assetsDir = assetsDirOf(pluginDir);
	const read = (file) => fs.readFileSync(file, 'utf8');

	const appCss = read(path.join(assetsDir, 'app.css'));
	const enhance = read(path.join(assetsDir, 'enhance.js'));
	const ourCss = read(path.join(pluginDir, 'styles.css'));
	const stubSource = read(path.join(pluginDir, 'test', 'obsidian-stub.cjs'));
	const bundleSource = read(path.join(pluginDir, 'main.js'));
	const boot = read(path.join(__dirname, 'boot.js'));

	return `<!doctype html><html><head><meta charset="utf-8">
<style>${appCss}</style>
<style>${ourCss}</style>
<style>
html, body { margin: 0; height: 100%; }
.harness-leaf { position: absolute; inset: 0; display: flex; flex-direction: column; }
.harness-leaf > .view-content { flex: 1 1 auto; overflow: hidden; }
</style>
</head><body class="theme-light mod-macos is-focused">
<div class="workspace-leaf-content harness-leaf" data-type="bases"><div class="view-content"><div class="bases-view" id="host"></div></div></div>
<script>${escapeScript(enhance)}</script>
<script>
window.global = window;
window.__modules = {};
window.__defineCjs = function (name, source) {
	const module = { exports: {} };
	new Function('module', 'exports', 'require', source)(module, module.exports, (wanted) => {
		if (!(wanted in window.__modules)) throw new Error('realbrowser: no module ' + wanted);
		return window.__modules[wanted];
	});
	window.__modules[name] = module.exports;
};
window.__defineCjs('obsidian', ${JSON.stringify(escapeScript(stubSource))});
</script>
<script>${escapeScript(boot)}</script>
<script>window.__defineCjs('bundle', ${JSON.stringify(escapeScript(bundleSource))}); window.__ready = true;</script>
</body></html>`;
}

module.exports = { ASSETS, assetsDirOf, buildPage };
