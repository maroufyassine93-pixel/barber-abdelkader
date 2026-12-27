// عميل Firebase REST خفيف — بلا SDK وبلا مفاتيح مضمّنة.
// config يأتي من إعدادات المستخدم (apiKey/projectId ليست أسرارًا؛ الحماية في القواعد).
(function (root) {
  'use strict';

  function parseConfig(text) {
    if (!text) return null;
    var obj = null;
    if (typeof text === 'object') obj = text;
    else {
      var s = String(text).trim();
      try { obj = JSON.parse(s); } catch (e) {
        obj = {};
        ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId', 'storageBucket']
          .forEach(function (k) {
            var m = s.match(new RegExp(k + '\\s*[:=]\\s*["\']([^"\']+)["\']'));
            if (m) obj[k] = m[1];
          });
      }
    }
    if (!obj || !obj.apiKey || !obj.projectId) return null;
    if (!/^[A-Za-z0-9_-]{10,}$/.test(obj.apiKey)) return null;
    if (!/^[a-z][a-z0-9-]{4,29}$/.test(obj.projectId)) return null;
    return { apiKey: obj.apiKey, projectId: obj.projectId,
      authDomain: obj.authDomain || (obj.projectId + '.firebaseapp.com'),
      appId: obj.appId || '' };
  }

  function slotId(date, time) { return date + '_' + String(time).replace(':', '-'); }

  // كم حجزًا قادمًا قبل هذا الوقت في نفس اليوم؟ slots عامة: date/time/state فقط.
  function queueBefore(slots, date, time) {
    var n = 0;
    (slots || []).forEach(function (s) {
      if (s && s.date === date && s.time < time && s.state === 'booked') n++;
    });
    return n;
  }
  function takenTimes(slots, date) {
    var out = {};
    (slots || []).forEach(function (s) {
      if (s && s.date === date && s.state === 'booked') out[s.time] = true;
    });
    return out;
  }
  function validTransition(from, to) {
    if (from === to) return true;
    if (from === 'upcoming') return to === 'done' || to === 'cancelled';
    return to === 'upcoming'; // إعادة فتح منجز/ملغي للإدارة فقط
  }
  function randomId(len) {
    len = len || 32;
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
    var out = '';
    if (root.crypto && crypto.getRandomValues) {
      var buf = new Uint8Array(len); crypto.getRandomValues(buf);
      for (var i = 0; i < len; i++) out += chars[buf[i] % chars.length];
    } else {
      for (var j = 0; j < len; j++) out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  // ---- ترميز قيم Firestore REST ----
  function enc(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (v && v.__ts) return { timestampValue: v.__ts };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
    if (typeof v === 'object') {
      var f = {}; Object.keys(v).forEach(function (k) { f[k] = enc(v[k]); });
      return { mapValue: { fields: f } };
    }
    return { stringValue: String(v) };
  }
  function dec(v) {
    if (!v || typeof v !== 'object') return null;
    if ('stringValue' in v) return v.stringValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('booleanValue' in v) return v.booleanValue;
    if ('timestampValue' in v) return v.timestampValue;
    if ('nullValue' in v) return null;
    if ('arrayValue' in v) return ((v.arrayValue || {}).values || []).map(dec);
    if ('mapValue' in v) return decFields((v.mapValue || {}).fields || {});
    return null;
  }
  function decFields(fields) {
    var o = {}; Object.keys(fields || {}).forEach(function (k) { o[k] = dec(fields[k]); });
    return o;
  }
  function encFields(obj) {
    var f = {}; Object.keys(obj).forEach(function (k) { f[k] = enc(obj[k]); });
    return f;
  }
  function docId(name) { return String(name || '').split('/').pop(); }

  function xhr(method, url, body, token, form) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open(method, url, true);
      x.timeout = 20000;
      if (token) x.setRequestHeader('Authorization', 'Bearer ' + token);
      if (body !== undefined && body !== null) {
        x.setRequestHeader('Content-Type', form ? 'application/x-www-form-urlencoded' : 'application/json');
      }
      x.onload = function () {
        var data = null;
        try { data = JSON.parse(x.responseText); } catch (e) {}
        if (x.status >= 200 && x.status < 300) resolve(data);
        else {
          var msg = (data && data.error && (data.error.message || data.error.status)) || ('HTTP ' + x.status);
          var err = new Error(msg); err.status = x.status; err.data = data;
          reject(err);
        }
      };
      x.onerror = function () { var e = new Error('NETWORK'); e.network = true; reject(e); };
      x.ontimeout = function () { var e = new Error('TIMEOUT'); e.network = true; reject(e); };
      x.send(body === undefined || body === null ? null : (form ? body : JSON.stringify(body)));
    });
  }

  function Client(config) {
    this.cfg = parseConfig(config);
    if (!this.cfg) throw new Error('CONFIG');
    this.base = 'https://firestore.googleapis.com/v1/projects/' + this.cfg.projectId +
      '/databases/(default)/documents';
    this.docRoot = 'projects/' + this.cfg.projectId + '/databases/(default)/documents';
  }
  Client.prototype.docPath = function (p) { return this.docRoot + '/' + p; };
  Client.prototype.signInAnonymous = function () {
    return xhr('POST', 'https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' +
      encodeURIComponent(this.cfg.apiKey), { returnSecureToken: true });
  };
  Client.prototype.signInEmail = function (email, password) {
    return xhr('POST', 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' +
      encodeURIComponent(this.cfg.apiKey),
      { email: email, password: password, returnSecureToken: true });
  };
  Client.prototype.refresh = function (refreshToken) {
    return xhr('POST', 'https://securetoken.googleapis.com/v1/token?key=' +
      encodeURIComponent(this.cfg.apiKey),
      'grant_type=refresh_token&refresh_token=' + encodeURIComponent(refreshToken), null, true)
      .then(function (d) {
        return { idToken: d.id_token, refreshToken: d.refresh_token, localId: d.user_id };
      });
  };
  Client.prototype.getDoc = function (path, token) {
    return xhr('GET', this.base + '/' + path, null, token).then(function (d) {
      return d && d.fields ? Object.assign({ _id: docId(d.name) }, decFields(d.fields)) : null;
    }).catch(function (e) { if (e.status === 404) return null; throw e; });
  };
  Client.prototype.query = function (collection, field, op, value, token, transaction) {
    var body = { structuredQuery: {
      from: [{ collectionId: collection }],
      where: { fieldFilter: { field: { fieldPath: field }, op: op, value: enc(value) } },
      limit: 500
    } };
    if (transaction) body.transaction = transaction;
    return xhr('POST', this.base + ':runQuery', body, token).then(function (rows) {
      return (rows || []).filter(function (r) { return r.document; }).map(function (r) {
        return Object.assign({ _id: docId(r.document.name) }, decFields(r.document.fields || {}));
      });
    });
  };
  Client.prototype.list = function (collection, token) {
    return xhr('POST', this.base + ':runQuery',
      { structuredQuery: { from: [{ collectionId: collection }], limit: 500 } }, token)
      .then(function (rows) {
        return (rows || []).filter(function (r) { return r.document; }).map(function (r) {
          return Object.assign({ _id: docId(r.document.name) }, decFields(r.document.fields || {}));
        });
      });
  };
  Client.prototype.beginTx = function (token) {
    return xhr('POST', this.base + ':beginTransaction', { options: { readWrite: {} } }, token)
      .then(function (d) { return d.transaction; });
  };
  Client.prototype.rollback = function (tx, token) {
    return xhr('POST', this.base + ':rollback', { transaction: tx }, token).catch(function () {});
  };
  Client.prototype.commit = function (writes, token, tx) {
    var body = { writes: writes };
    if (tx) body.transaction = tx;
    return xhr('POST', this.base + ':commit', body, token);
  };
  Client.prototype.batchGet = function (paths, token, tx) {
    var body = { documents: paths.map(this.docPath.bind(this)) };
    if (tx) body.transaction = tx;
    return xhr('POST', this.base + ':batchGet', body, token).then(function (rows) {
      var out = {};
      (rows || []).forEach(function (r) {
        if (r.found) out[docId(r.found.name)] =
          Object.assign({ _id: docId(r.found.name) }, decFields(r.found.fields || {}));
        else if (r.missing) out[docId(r.missing)] = null;
      });
      return out;
    });
  };
  Client.prototype.createWrite = function (path, fields) {
    return { update: { name: this.docPath(path), fields: encFields(fields) },
      currentDocument: { exists: false } };
  };
  Client.prototype.setWrite = function (path, fields, mask) {
    var w = { update: { name: this.docPath(path), fields: encFields(fields) } };
    if (mask) w.updateMask = { fieldPaths: mask };
    return w;
  };
  Client.prototype.deleteWrite = function (path) { return { delete: this.docPath(path) }; };

  // حجز ذرّي: slot حتمي + booking خاص + رمز حالة + حدّ سبام، في transaction واحدة.
  // يرجع {bookingId, token, queueBefore} — العدد من slots العامة قبل الكتابة.
  Client.prototype.createBooking = function (auth, input, opts) {
    opts = opts || {};
    var self = this, attempt = 0;
    function once() {
      attempt++;
      var bookingId = 'bk_' + randomId(24);
      var token = randomId(40);
      var sid = slotId(input.date, input.time);
      var nowIso = new Date().toISOString();
      return self.beginTx(auth.idToken).then(function (tx) {
        var paths = ['slots/' + sid];
        if (!opts.admin) paths.push('rateLimits/' + auth.localId);
        return self.batchGet(paths, auth.idToken, tx).then(function (got) {
          if (got[sid]) { var e = new Error('SLOT_TAKEN'); e.code = 'SLOT_TAKEN'; throw e; }
          if (!opts.admin) {
            var rate = got[auth.localId];
            if (rate && rate.lastAt && (Date.now() - Date.parse(rate.lastAt)) < 60000) {
              var e2 = new Error('RATE_LIMIT'); e2.code = 'RATE_LIMIT'; throw e2;
            }
            if (rate && rate.day === input.today && Number(rate.count) >= 3) {
              var e3 = new Error('RATE_LIMIT_DAY'); e3.code = 'RATE_LIMIT_DAY'; throw e3;
            }
          }
          return self.query('slots', 'date', 'EQUAL', input.date, auth.idToken, tx)
            .then(function (slots) {
              var before = queueBefore(slots, input.date, input.time);
              var booking = {
                name: input.name, phone: input.phone || '', note: input.note || '',
                services: input.services, total: input.total,
                date: input.date, time: input.time, slotId: sid,
                status: 'upcoming', source: opts.admin ? 'admin' : 'online',
                createdBy: auth.localId, statusTokenId: token,
                createdAt: { __ts: nowIso }, updatedAt: { __ts: nowIso }
              };
              var writes = [
                self.createWrite('slots/' + sid,
                  { date: input.date, time: input.time, state: 'booked', bookingId: bookingId, createdAt: { __ts: nowIso } }),
                self.createWrite('bookings/' + bookingId, booking),
                self.createWrite('statusTokens/' + token, {
                  bookingId: bookingId, date: input.date, time: input.time,
                  services: input.services, total: input.total, status: 'upcoming',
                  createdAt: { __ts: nowIso }, updatedAt: { __ts: nowIso }
                })
              ];
              if (!opts.admin) {
                var rate = got[auth.localId];
                var count = (rate && rate.day === input.today) ? Number(rate.count || 0) + 1 : 1;
                writes.push(self.setWrite('rateLimits/' + auth.localId, {
                  uid: auth.localId, day: input.today, count: count,
                  lastAt: { __ts: nowIso }, updatedAt: { __ts: nowIso }
                }));
              }
              return self.commit(writes, auth.idToken, tx).then(function () {
                return { bookingId: bookingId, token: token, slotId: sid, queueBefore: before };
              });
            });
        }).catch(function (e) {
          return self.rollback(tx, auth.idToken).then(function () { throw e; });
        });
      }).catch(function (e) {
        if ((e.status === 409 || /ABORTED/.test(e.message || '')) && attempt < 3) return once();
        throw e;
      });
    }
    return once();
  };

  // حالة الحجز برمزه الخاص + عدد من قبله الآن (يتحدث مع الإلغاء/الإتمام).
  Client.prototype.bookingStatus = function (token, authToken) {
    var self = this;
    return this.getDoc('statusTokens/' + token, authToken).then(function (st) {
      if (!st) return null;
      if (st.status !== 'upcoming') { st.queueBefore = null; return st; }
      return self.query('slots', 'date', 'EQUAL', st.date, authToken).then(function (slots) {
        st.queueBefore = queueBefore(slots, st.date, st.time);
        return st;
      });
    });
  };

  var api = { parseConfig: parseConfig, slotId: slotId, queueBefore: queueBefore,
    takenTimes: takenTimes, validTransition: validTransition, randomId: randomId,
    enc: enc, dec: dec, encFields: encFields, decFields: decFields, Client: Client };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BarberOnline = api;
})(typeof window !== 'undefined' ? window : this);
