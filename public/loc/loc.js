'use strict';
(function () {
  var token = location.pathname.split('/').pop(), b = document.getElementById('b'), m = document.getElementById('m');
  function say(t, cls) { m.hidden = false; m.className = 'm ' + (cls || ''); m.textContent = t; }
  fetch('/api/public/loc/' + encodeURIComponent(token)).then(function (r) { if (!r.ok) { b.disabled = true; say('This link has expired or was already used. Please call Elie & Sons.', 'bad'); } });
  b.onclick = function () {
    if (!navigator.geolocation) return say('This phone cannot share its location. Please call Elie & Sons.', 'bad');
    b.disabled = true; say('Finding your position…');
    navigator.geolocation.getCurrentPosition(function (p) {
      fetch('/api/public/loc/' + encodeURIComponent(token), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }) })
        .then(function (r) { if (r.ok) say('Thank you. Your location was sent to Elie & Sons.', 'ok'); else { say('The link has expired. Please call Elie & Sons.', 'bad'); } })
        .catch(function () { b.disabled = false; say('No connection. Please try again.', 'bad'); });
    }, function () { b.disabled = false; say('Location permission was refused or unavailable. Allow location for this page and try again, or call us.', 'bad'); }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  };
})();
