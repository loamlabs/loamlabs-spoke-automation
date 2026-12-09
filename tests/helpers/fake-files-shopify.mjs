// A fake Shopify for the slip pictures (Files upload, file status, order tags). In memory, no network. Test-only.
//   const shop = makeFakeShopify({ readyAfter: 1 });   shop.gql(query, variables) | shop.fetchImpl(url, init) | shop.state
// Options (all default off): readyAfter (polls before READY, default 1), neverReady, failProcessing, failStaged, failUpload (true, or a file name that fails), failFileCreate,
//   appendOnDuplicate (Shopify ignores REPLACE and appends an id to the name), staleFor (after a REPLACE the old picture shows for this many polls), noSize (no original size in the answer),
//   orderReadFails, cancelledAt, tagError, orderTags: { <gid>: [tags] }.
const bytesOf = async (blob) => Buffer.from(await blob.arrayBuffer());

/** A tiny buffer that starts like a real PNG header with these dimensions (the code only reads width and height at bytes 16 and 20). `tag` makes two "pictures" differ in size. */
export function fakePng(width = 1400, height = 1800, tag = '') {
  const b = Buffer.alloc(33 + tag.length);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20);
  b.write(tag, 33, 'utf8');
  return b;
}

/** A clock for the polling loop: sleeping moves it forward, so a "35 second" wait takes no real time. */
export function makeClock() { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; }, at: () => t }; }

export function makeFakeShopify(opt = {}) {
  const o = { readyAfter: 1, ...opt };
  const st = { events: [], files: new Map(), byId: new Map(), uploads: new Map(), tags: {}, modes: [], stagedCount: 0, nextId: 1, polls: 0 };
  const tagsOf = (gid) => (st.tags[gid] = st.tags[gid] || [...((o.orderTags || {})[gid] || [])]);
  const dims = (b) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });

  async function gql(query, v = {}) {
    if (query.includes('slipOrderState')) {
      st.events.push('order-state');
      if (o.orderReadFails) throw new Error('Shopify answered 500');
      return { order: { id: v.id, tags: [...tagsOf(v.id)], cancelledAt: o.cancelledAt || null } };
    }
    if (query.includes('slipStaged')) {
      const name = v.input[0].filename; st.events.push(`staged ${name}`);
      if (o.failStaged) return { stagedUploadsCreate: { stagedTargets: [], userErrors: [{ field: ['input'], message: 'not allowed' }] } };
      const n = ++st.stagedCount;
      return { stagedUploadsCreate: { stagedTargets: [{ url: `https://staged.fake/upload/${n}/${name}`, resourceUrl: `https://staged.fake/resource/${n}/${name}`, parameters: [{ name: 'key', value: `k${n}` }, { name: 'Content-Type', value: 'image/png' }] }], userErrors: [] } };
    }
    if (query.includes('slipFileCreate')) {
      const f = v.files[0]; st.events.push(`file-create ${f.filename}`); st.modes.push(f.duplicateResolutionMode);
      if (o.failFileCreate) throw new Error('Access denied for fileCreate field. Required access: `write_files` access scope.');
      const bytes = st.uploads.get(f.originalSource);
      if (!bytes) return { fileCreate: { files: [], userErrors: [{ field: ['files', '0', 'originalSource'], message: 'the source was not uploaded', code: 'INVALID' }] } };
      const existing = st.files.get(f.filename);
      let entry;
      if (existing && f.duplicateResolutionMode === 'REPLACE' && !o.appendOnDuplicate) { entry = existing; entry.old = entry.bytes; entry.bytes = bytes; entry.polls = 0; entry.replaced = true; }
      else {
        const stored = existing ? f.filename.replace(/\.png$/, `_${(1000 + st.nextId).toString(16)}.png`) : f.filename;
        entry = { id: `gid://shopify/MediaImage/${st.nextId++}`, requested: f.filename, stored, bytes, old: null, polls: 0 };
        st.byId.set(entry.id, entry); st.files.set(stored, entry);
        if (!existing) st.files.set(f.filename, entry);
      }
      if (!st.byId.has(entry.id)) st.byId.set(entry.id, entry);
      return { fileCreate: { files: [{ id: entry.id, fileStatus: 'UPLOADED' }], userErrors: [] } };
    }
    if (query.includes('slipFileState')) {
      st.polls++; const e = st.byId.get(v.id); if (!e) return { node: null };
      e.polls++; st.events.push(`file-state ${e.requested} ${e.polls}`);
      if (o.failProcessing) return { node: { id: e.id, fileStatus: 'FAILED', fileErrors: [{ code: 'INVALID_IMAGE_FILE_SIZE', message: 'the picture could not be read' }], image: null, originalSource: null } };
      if (o.neverReady || e.polls <= o.readyAfter) return { node: { id: e.id, fileStatus: 'PROCESSING', fileErrors: [], image: null, originalSource: null } };
      const shown = e.replaced && o.staleFor && e.polls <= o.readyAfter + o.staleFor && e.old ? e.old : e.bytes, d = dims(shown);
      return { node: { id: e.id, fileStatus: 'READY', fileErrors: [], image: { url: `https://cdn.fake/s/files/1/0001/files/${e.stored}?v=${e.polls}`, width: d.w, height: d.h }, originalSource: o.noSize ? null : { fileSize: shown.length } } };
    }
    if (query.includes('slipTag')) {
      st.events.push(`tag ${v.tags.join(',')}`);
      if (o.tagError) return { tagsAdd: { userErrors: [{ field: ['tags'], message: 'too many tags' }] } };
      const t = tagsOf(v.id); for (const x of v.tags) if (!t.includes(x)) t.push(x);
      return { tagsAdd: { userErrors: [] } };
    }
    throw new Error('the fake Shopify does not know this query: ' + String(query).slice(0, 60));
  }

  async function fetchImpl(url, init = {}) {
    const m = /^https:\/\/staged\.fake\/upload\/(\d+)\/(.+)$/.exec(String(url));
    if (!m) throw new Error('unexpected address ' + url);
    const name = decodeURIComponent(m[2]);
    if (o.failUpload === true || o.failUpload === name) { st.events.push(`upload-failed ${name}`); return { ok: false, status: 500 }; }
    const form = init.body; if (!(form instanceof FormData)) throw new Error('the upload must be a multipart form');
    const keys = [...form.keys()]; if (keys[keys.length - 1] !== 'file' || keys[0] !== 'key') throw new Error('parameters first, file last: ' + keys.join(','));
    const file = form.get('file'); st.uploads.set(`https://staged.fake/resource/${m[1]}/${m[2]}`, await bytesOf(file)); st.events.push(`upload ${name}`);
    return { ok: true, status: 201 };
  }
  return { gql, fetchImpl, state: st, tagsOf };
}
