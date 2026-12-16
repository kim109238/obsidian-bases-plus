'use strict';
const fs = require('fs');
const path = require('path');

const ASSETS = ['app.css', 'enhance.js'];

function assetsDirOf(pluginDir) {
	return path.join(pluginDir, 'test', 'preview', '.assets');
}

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
