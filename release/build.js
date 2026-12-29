#!/usr/bin/env node
/**
 * Builds the release downloads. Run by .github/workflows/release.yml on every
 * new version; runs the same on a laptop, for trying a build before it ships.
 *
 *   node release/build.js                          every platform, into dist/
 *   node release/build.js --platforms windows-x64  just one (comma-separated)
 *   node release/build.js --out <folder>           somewhere other than dist/
 *
 * What it makes, in dist/:
 *
 *   Queueify-windows-x64.zip       unzip, double-click Queueify.bat
 *   Queueify-mac-arm64.zip         Apple Silicon
 *   Queueify-mac-x64.zip           Intel Macs
 *   Queueify-linux-x64.tar.gz
 *   queueify-app-<version>.tar.gz  the app alone - what one-click updates download
 *   latest.json                    what the updater reads to find it
 *   SHA256SUMS.txt
 *   release-notes.md               which file to download, and a link to what
 *                                  changed
 *
 * The download names carry no version, so the website can link to
 * github.com/.../releases/latest/download/Queueify-windows-x64.zip and never
 * need changing. The Windows installer (Queueify-Setup.exe) is built from the
 * Windows folder by the workflow, on Windows, with Inno Setup.
 *
 * What goes in is what git tracks, minus what .gitattributes marks
 * export-ignore - so .env, tokens, data/ and anything else git ignores can
 * never ride along, however the working copy looks.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync, execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const REPOSITORY = process.env.GITHUB_REPOSITORY || 'conditionull/queueify';
// The Node bundled with every download. Its newest release is picked at build
// time, so security fixes arrive with the next Queueify release.
const NODE_MAJOR = Number(process.env.QUEUEIFY_NODE_MAJOR) || 24;
// How many changelog sections latest.json carries, for somebody several
// versions behind to see what they are getting.
const CHANGES_IN_FEED = 15;

// Parts of packages Queueify never reads, left out of every download. The
// theme editor reads lucide-static's icons/ folder and LICENSE only (see
// LUCIDE_DIR in services/themeStore.js); its fonts and bundles are most of a
// 60 MB package.
const PRUNED = [
    'node_modules/lucide-static/dist',
    'node_modules/lucide-static/font',
    'node_modules/lucide-static/sprite.svg',
    'node_modules/lucide-static/icon-nodes.json',
    'node_modules/lucide-static/tags.json'
];

const PLATFORMS = {
    'windows-x64': { node: 'win-x64', nodeArchive: 'zip', binary: 'node.exe', scripts: ['Queueify.bat'], archive: 'zip' },
    'mac-arm64': { node: 'darwin-arm64', nodeArchive: 'tar.gz', binary: 'bin/node', scripts: ['Queueify.command'], archive: 'zip' },
    'mac-x64': { node: 'darwin-x64', nodeArchive: 'tar.gz', binary: 'bin/node', scripts: ['Queueify.command'], archive: 'zip' },
    'linux-x64': { node: 'linux-x64', nodeArchive: 'tar.gz', binary: 'bin/node', scripts: ['start.sh'], archive: 'tar.gz' }
};

/* ---------------------------------------------------------------- options */

function option(args, name) {
    const index = args.indexOf(name);
    return index === -1 ? null : args[index + 1];
}

function parseArgs(args) {
    const platforms = (option(args, '--platforms') || Object.keys(PLATFORMS).join(','))
        .split(',').map(name => name.trim()).filter(Boolean);

    for (const name of platforms) {
        if (!PLATFORMS[name]) throw new Error(`Unknown platform "${name}". Known: ${Object.keys(PLATFORMS).join(', ')}`);
    }

    return {
        out: path.resolve(option(args, '--out') || path.join(ROOT, 'dist')),
        platforms
    };
}

/* ---------------------------------------------------------------- helpers */

function run(command, args, options = {}) {
    return execFileSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'], ...options });
}

// See services/updater.js: on Windows, the tar on PATH may be Git's GNU tar,
// which reads "C:\..." as a remote host. The system one is bsdtar.
function tar() {
    return process.platform === 'win32'
        ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar';
}

function sha256(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function clean(dir) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
}

/* ------------------------------------------------------------- the app */

/** Paths .gitattributes marks export-ignore - kept out of every download. */
function exportIgnored() {
    let text = '';
    try {
        text = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
    } catch {
        return [];
    }

    return text.split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#') && /\sexport-ignore\b/.test(line))
        .map(line => line.split(/\s+/)[0].replace(/^\//, '').replace(/\/\*\*$|\/$/, ''));
}

/**
 * What git tracks, plus new files not yet committed but not ignored either -
 * so a build made while working on a change includes it, while .env and
 * tokens, which git ignores, still cannot.
 */
function releaseFiles() {
    const listed = run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT })
        .toString('utf8').split('\0').filter(Boolean);
    const ignored = exportIgnored();

    return [...new Set(listed)].filter(file => {
        if (ignored.some(prefix => file === prefix || file.startsWith(`${prefix}/`))) return false;
        // Deleted in the working copy but not yet committed.
        return fs.existsSync(path.join(ROOT, file));
    });
}

function stageApp(stage) {
    clean(stage);

    for (const file of releaseFiles()) {
        const target = path.join(stage, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(ROOT, file), target);
    }

    // The runtime dependencies only: no Playwright, and no install scripts -
    // Queueify has no native modules, which is also why one app folder runs
    // on every platform.
    // One fixed command line, through the shell: npm is a .cmd on Windows,
    // which Node only runs that way.
    execSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', {
        cwd: stage,
        stdio: ['ignore', 'inherit', 'inherit']
    });

    for (const unused of PRUNED) fs.rmSync(path.join(stage, unused), { recursive: true, force: true });
    dropCommandLinks(stage);
    refuseLinks(stage);

    return JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
}

/**
 * npm puts each package's command-line tools in node_modules/.bin, and on
 * Linux and macOS, where releases are built, those are symlinks. Queueify
 * never runs them, and a symlink in a download is broken everywhere: copying
 * the app into a package turned one into an absolute path on the build
 * computer, the Windows installer could not read it, and Windows' tar can
 * fail on one in the update package. So no .bin folder ships, at any depth.
 */
function dropCommandLinks(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.name === '.bin') fs.rmSync(full, { recursive: true, force: true });
        else if (entry.isDirectory()) dropCommandLinks(full);
    }
}

/** Fails the build on any symlink left in a folder that becomes a download. */
function refuseLinks(root, dir = root) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) {
            throw new Error(`${path.relative(root, full)} is a symlink. A download cannot hold one: Windows cannot follow it, and it points into this computer.`);
        }
        if (entry.isDirectory()) refuseLinks(root, full);
    }
}

/**
 * Loads the staged app the way a streamer's computer will: its startup check,
 * its dashboard and the modules behind them, from the staged folder alone and
 * against an empty data folder. A pruned file something still needs, or a
 * package npm left out, fails the build here instead of on somebody's stream.
 */
function smokeTest(stage) {
    const data = fs.mkdtempSync(path.join(require('os').tmpdir(), 'queueify-smoke-'));
    try {
        run(process.execPath, ['-e', [
            "require('./helpers/ensureDependencies')();",
            "require('./setup/server');",
            "require('./widget/server');",
            "require('./services/themeStore');",
            "require('./services/updater');",
            "if (!require('fs').readdirSync(require('path').join('node_modules', 'lucide-static', 'icons')).length) throw new Error('no icons');",
            "process.exit(0);"
        ].join('')], {
            cwd: stage,
            env: { ...process.env, QUEUEIFY_DATA_DIR: data, QUEUEIFY_INSTALL_DIR: data, QUEUEIFY_WIDGET_URL: 'http://127.0.0.1:9' },
            stdio: ['ignore', 'ignore', 'inherit']
        });
    } finally {
        fs.rmSync(data, { recursive: true, force: true });
    }
}

function packApp(stage, file) {
    run(tar(), ['-czf', file, '-C', stage, '.']);
}

/* ------------------------------------------------------------- the runtime */

async function fetchBuffer(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

async function latestNode(major) {
    const releases = JSON.parse((await fetchBuffer('https://nodejs.org/dist/index.json')).toString('utf8'));
    const release = releases.find(item => item.version.startsWith(`v${major}.`));
    if (!release) throw new Error(`No Node ${major} release found.`);
    return release.version;
}

/**
 * Downloads Node for one platform, checks it against the checksums Node
 * publishes, and returns the folder holding its binary and licence. Cached
 * in dist/.cache, so a second build does not download it again.
 */
async function fetchRuntime(platform, nodeVersion, cacheDir) {
    const spec = PLATFORMS[platform];
    const base = `node-${nodeVersion}-${spec.node}`;
    const archiveName = `${base}.${spec.nodeArchive}`;
    const archive = path.join(cacheDir, archiveName);
    const unpacked = path.join(cacheDir, base);

    if (fs.existsSync(path.join(unpacked, spec.binary))) return unpacked;

    fs.mkdirSync(cacheDir, { recursive: true });

    if (!fs.existsSync(archive)) {
        const url = `https://nodejs.org/dist/${nodeVersion}/${archiveName}`;
        console.log(`Downloading ${url}`);
        fs.writeFileSync(archive, await fetchBuffer(url));
    }

    const sums = (await fetchBuffer(`https://nodejs.org/dist/${nodeVersion}/SHASUMS256.txt`)).toString('utf8');
    const expected = sums.split('\n').map(line => line.trim().split(/\s+/)).find(([, name]) => name === archiveName)?.[0];
    if (!expected || expected !== sha256(archive)) {
        fs.rmSync(archive, { force: true });
        throw new Error(`${archiveName} does not match Node's published checksum.`);
    }

    const members = [`${base}/${spec.binary}`, `${base}/LICENSE`];

    if (spec.nodeArchive === 'zip' && process.platform !== 'win32') {
        run('unzip', ['-q', '-o', archive, ...members, '-d', cacheDir]);
    } else {
        // bsdtar reads zip as well as tar.gz.
        run(tar(), ['-xf', archive, '-C', cacheDir, ...members]);
    }

    return unpacked;
}

/* ------------------------------------------------------------- downloads */

function assemble(platform, { stage, runtimeDir, out }) {
    const spec = PLATFORMS[platform];
    const folder = path.join(out, `Queueify-${platform}`, 'Queueify');
    clean(folder);

    fs.cpSync(stage, path.join(folder, 'app'), { recursive: true });

    fs.mkdirSync(path.join(folder, 'runtime'));
    const binaryName = path.basename(spec.binary);
    fs.copyFileSync(path.join(runtimeDir, spec.binary), path.join(folder, 'runtime', binaryName));
    fs.copyFileSync(path.join(runtimeDir, 'LICENSE'), path.join(folder, 'runtime', 'LICENSE'));
    fs.chmodSync(path.join(folder, 'runtime', binaryName), 0o755);

    fs.copyFileSync(path.join(__dirname, 'launcher.js'), path.join(folder, 'runtime', 'launcher.js'));
    for (const script of spec.scripts) {
        fs.copyFileSync(path.join(__dirname, script), path.join(folder, script));
        fs.chmodSync(path.join(folder, script), 0o755);
    }

    fs.writeFileSync(path.join(folder, 'README.txt'), readme(platform));
    refuseLinks(folder);
    return folder;
}

function readme(platform) {
    const start = PLATFORMS[platform].scripts[0];
    const lines = [
        'Queueify',
        '',
        // Named without its extension, which Windows and macOS hide.
        platform === 'linux-x64'
            ? 'Start it from a terminal in this folder: ./start.sh'
            : `Start it: double-click "${start.replace(/\.\w+$/, '')}".`,
        '',
        'It opens the setup page in your browser. Keep the window it opens running',
        'while you stream - closing it stops Queueify.',
        '',
        'Your logins, settings, and themes are saved in the "data" folder here.',
        'Updates never touch it. To move Queueify, move this whole folder.',
        '',
        'Updating: the dashboard shows an Update button when a new version is out.',
        '',
        // The docs site's address, never a local dev server's: this file ships
        'Which file is which, checking a download, and uninstalling:',
        'https://queueify-docs.vercel.app/getting-started/download',
        '',
        'Help: https://queueify-docs.vercel.app',
        ''
    ];
    return lines.filter(line => line !== null).join(platform === 'windows-x64' ? '\r\n' : '\n');
}

function archiveFolder(platform, folder, out) {
    const spec = PLATFORMS[platform];
    const parent = path.dirname(folder);
    const file = path.join(out, `Queueify-${platform}.${spec.archive}`);
    fs.rmSync(file, { force: true });

    if (spec.archive === 'tar.gz') {
        run(tar(), ['-czf', file, '-C', parent, 'Queueify']);
    } else if (process.platform === 'win32') {
        // bsdtar writes a zip when the name ends in .zip.
        run(tar(), ['-a', '-cf', file, '-C', parent, 'Queueify']);
    } else {
        // Info-ZIP keeps the executable bit, which a Mac needs on the start
        // script and on node.
        run('zip', ['-qry', file, 'Queueify'], { cwd: parent });
    }

    return file;
}

/* ------------------------------------------------------------- the feed */

/** The changelog's sections, newest first, as written. */
function changelogSections(markdown) {
    return markdown.split(/^## /m).slice(1).map(section => {
        const version = section.split(/\r?\n/)[0].trim().split(/\s+/)[0];
        return { version, markdown: `## ${section}`.trim() };
    }).filter(section => /^\d+\.\d+\.\d+$/.test(section.version));
}

/**
 * The GitHub release page: which file to download, and a link to what changed.
 * The changes themselves stay on the website, because they buried the
 * downloads. The links are there again at the end because GitHub lists the
 * files below, under names that mean nothing to somebody who has never seen
 * them.
 *
 * Links name the version, so an old release's page gives you that release.
 */
function releaseNotes(version) {
    const base = `https://github.com/${REPOSITORY}/releases/download/v${version}`;
    const file = name => `[**\`${name}\`**](${base}/${name})`;
    const banner = text => `<div align="center">\n\n⊹₊ ˚‧︵‿₊୨ ${text} ୧₊‿︵‧ ˚ ₊⊹\n\n</div>`;

    return [
        banner('**Which one do I download?**'),
        '',
        '| Your computer | Download this | Then |',
        '| --- | --- | --- |',
        `| **Windows** | ${file('Queueify-Setup.exe')} | Open it and click through |`,
        `| **Mac** with an M1 chip or newer | ${file('Queueify-mac-arm64.zip')} | Unzip it and double-click **Queueify** |`,
        `| **Mac** with an Intel chip | ${file('Queueify-mac-x64.zip')} | Unzip it and double-click **Queueify** |`,
        `| **Linux**, 64-bit Intel or AMD | ${file('Queueify-linux-x64.tar.gz')} | Unpack it and run \`./start.sh\` |`,
        '',
        '- **Not sure which Mac you have?** Open the Apple menu and choose **About This Mac**',
        '- **Windows warns you the first time?** Click **More info**, then **Run anyway**',
        '- **Mac warns you the first time?** Click **Done**, then go to **System Settings → Privacy & Security → Open Anyway**',
        `- **Don't want to install anything on Windows?** Get ${file('Queueify-windows-x64.zip')}, unzip it, and double-click **Queueify**`,
        '- **Already have Queueify?** Press **Update now** in the dashboard',
        '',
        'Stuck? [Read the install guide](https://queueify-docs.vercel.app/getting-started/installation)',
        '',
        // The website's own id for a version: changelog.ts in the site.
        `**What's new in ${version}?** [Read the changelog](https://queueify-docs.vercel.app/changelog#v${version.replaceAll('.', '-')})`,
        '',
        '---',
        '',
        banner('**Pick your download**'),
        '',
        '<div align="center">',
        '',
        [
            `[**Windows**](${base}/Queueify-Setup.exe)`,
            `[**Mac (M1 or newer)**](${base}/Queueify-mac-arm64.zip)`,
            `[**Mac (Intel)**](${base}/Queueify-mac-x64.zip)`,
            `[**Linux**](${base}/Queueify-linux-x64.tar.gz)`
        ].join(' · '),
        '',
        "You don't need any other file in the list below",
        '',
        '</div>',
        ''
    ].join('\n');
}

function minimumNode(pkg) {
    const match = /(\d+)/.exec(pkg.engines?.node || '');
    return match ? Number(match[1]) : null;
}

function writeFeed({ out, pkg, appFile, nodeVersion }) {
    const sections = changelogSections(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'));
    const name = path.basename(appFile);

    const feed = {
        version: pkg.version,
        url: `https://github.com/${REPOSITORY}/releases/download/v${pkg.version}/${name}`,
        sha256: sha256(appFile),
        size: fs.statSync(appFile).size,
        minNode: minimumNode(pkg),
        node: nodeVersion,
        changes: sections.slice(0, CHANGES_IN_FEED)
    };

    fs.writeFileSync(path.join(out, 'latest.json'), JSON.stringify(feed, null, 2) + '\n');

    fs.writeFileSync(path.join(out, 'release-notes.md'), releaseNotes(pkg.version));

    return feed;
}

function writeSums(out, files) {
    const lines = files.map(file => `${sha256(file)}  ${path.basename(file)}`);
    fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
}

/* ------------------------------------------------------------------ main */

async function build(args = process.argv.slice(2)) {
    const options = parseArgs(args);
    const { out } = options;
    const stage = path.join(out, 'stage');
    fs.mkdirSync(out, { recursive: true });

    console.log('Staging the app...');
    const pkg = stageApp(stage);
    smokeTest(stage);

    const appFile = path.join(out, `queueify-app-${pkg.version}.tar.gz`);
    packApp(stage, appFile);

    const nodeVersion = await latestNode(NODE_MAJOR);
    const files = [appFile];

    for (const platform of options.platforms) {
        console.log(`Building ${platform} with Node ${nodeVersion}...`);
        const runtimeDir = await fetchRuntime(platform, nodeVersion, path.join(out, '.cache'));
        const folder = assemble(platform, { stage, runtimeDir, out });
        files.push(archiveFolder(platform, folder, out));
    }

    const feed = writeFeed({ out, pkg, appFile, nodeVersion });
    writeSums(out, files);

    console.log('');
    for (const file of [...files, path.join(out, 'latest.json')]) {
        console.log(`  ${path.relative(ROOT, file)}  ${(fs.statSync(file).size / 1048576).toFixed(1)} MB`);
    }
    console.log('');

    return { feed, files, stage, out };
}

if (require.main === module) {
    build().catch(err => {
        console.error(err.message);
        process.exit(1);
    });
}

module.exports = { build, changelogSections, exportIgnored, releaseFiles, releaseNotes, PLATFORMS };
