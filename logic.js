// منطق الحجز النقي — يُستعمل في التطبيق ويُختبر بـ Node
(function (root) {
  'use strict';
  var SERVICES = [
    { key: 'adult', name: 'حلاقة الشعر للكبار', icon: '✂️' },
    { key: 'beard', name: 'حلاقة الدقن', icon: '🪒' },
    { key: 'kids', name: 'حلاقة الشعر للأطفال', icon: '🧒' }
  ];
  function serviceName(key) {
    for (var i = 0; i < SERVICES.length; i++) if (SERVICES[i].key === key) return SERVICES[i].name;
    return key;
  }
  function totalFor(keys, prices) {
    var t = 0;
    (keys || []).forEach(function (k) { t += Number(prices[k]) || 0; });
    return t;
  }
  function validPrice(v) {
    var n = Number(v);
    return isFinite(n) && n >= 0 && Math.floor(n) === n;
  }
  // تعارض: حجز غير ملغي في نفس التاريخ والوقت (مع استثناء الحجز الجاري تعديله)
  function hasConflict(bookings, date, time, excludeId) {
    return (bookings || []).some(function (b) {
      return b.id !== excludeId && b.status !== 'cancelled' && b.date === date && b.time === time;
    });
  }
  function bookedTimes(bookings, date, excludeId) {
    var out = {};
    (bookings || []).forEach(function (b) {
      if (b.id !== excludeId && b.status !== 'cancelled' && b.date === date) out[b.time] = true;
    });
    return out;
  }
  // توليد أوقات العمل من الفتح إلى الإغلاق (آخر حجز يبدأ قبل الإغلاق)
  function makeSlots(open, close, stepMin) {
    var slots = [];
    var o = toMin(open), c = toMin(close), step = Number(stepMin) || 30;
    if (o === null || c === null || step <= 0 || c <= o) return slots;
    for (var m = o; m < c; m += step) slots.push(toHHMM(m));
    return slots;
  }
  function toMin(hhmm) {
    if (!/^\d{2}:\d{2}$/.test(hhmm || '')) return null;
    var p = hhmm.split(':'); return Number(p[0]) * 60 + Number(p[1]);
  }
  function toHHMM(m) {
    var h = Math.floor(m / 60), mm = m % 60;
    return (h < 10 ? '0' : '') + h + ':' + (mm < 10 ? '0' : '') + mm;
  }
  // التحقق من حجز: يرجع رسالة خطأ عربية أو null
  function validateBooking(input, bookings, now) {
    if (!input.name || !String(input.name).trim()) return 'اكتب اسم الزبون';
    if (!input.services || !input.services.length) return 'اختر خدمة واحدة على الأقل';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date || '')) return 'اختر التاريخ';
    if (!/^\d{2}:\d{2}$/.test(input.time || '')) return 'اختر الوقت';
    var today = fmtDate(now);
    if (input.date < today) return 'التاريخ في الماضي';
    if (input.date === today) {
      var nowHHMM = toHHMM(now.getHours() * 60 + now.getMinutes());
      if (input.time <= nowHHMM) return 'الوقت فات اليوم، اختر وقتًا لاحقًا';
    }
    if (hasConflict(bookings, input.date, input.time, input.id)) return 'هذا الوقت محجوز، اختر وقتًا آخر';
    return null;
  }
  function fmtDate(d) {
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }
  function revenue(bookings, predicate) {
    var t = 0;
    (bookings || []).forEach(function (b) {
      if (b.status === 'done' && predicate(b)) t += Number(b.total) || 0;
    });
    return t;
  }
  function topService(bookings) {
    var counts = {}, best = null, bestN = 0;
    (bookings || []).forEach(function (b) {
      if (b.status !== 'done') return;
      (b.services || []).forEach(function (k) {
        counts[k] = (counts[k] || 0) + 1;
        if (counts[k] > bestN) { bestN = counts[k]; best = k; }
      });
    });
    return best ? { key: best, name: serviceName(best), count: bestN } : null;
  }
  function searchBookings(bookings, q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return bookings.slice();
    return bookings.filter(function (b) {
      return (b.name || '').toLowerCase().indexOf(q) >= 0 ||
             (b.phone || '').replace(/\s/g, '').indexOf(q.replace(/\s/g, '')) >= 0;
    });
  }
  var api = { SERVICES: SERVICES, serviceName: serviceName, totalFor: totalFor,
    validPrice: validPrice, hasConflict: hasConflict, bookedTimes: bookedTimes,
    makeSlots: makeSlots, validateBooking: validateBooking, fmtDate: fmtDate,
    revenue: revenue, topService: topService, searchBookings: searchBookings };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BarberLogic = api;
})(typeof window !== 'undefined' ? window : this);
