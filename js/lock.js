// Pantalla de código al estilo del iPhone.
(function () {
  var CODE = '0000';
  var KEY = 'app-desbloqueada';
  var root = document.documentElement;

  function unlocked() {
    try {
      return sessionStorage.getItem(KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  if (unlocked()) {
    root.classList.remove('locked');
    return;
  }

  function init() {
    var lock = document.getElementById('lock');
    var dots = lock.querySelectorAll('.lock-dot');
    var dotsBox = lock.querySelector('.lock-dots');
    var title = lock.querySelector('.lock-title');
    var del = document.getElementById('lock-delete');
    var value = '';
    var busy = false;

    function paint() {
      for (var i = 0; i < dots.length; i++) dots[i].classList.toggle('on', i < value.length);
      del.textContent = value.length ? 'Borrar' : '';
      del.disabled = !value.length;
    }

    function open() {
      try {
        sessionStorage.setItem(KEY, '1');
      } catch (e) {
        /* sin almacenamiento: se pedirá otra vez al recargar */
      }
      lock.classList.add('opening');
      setTimeout(function () {
        root.classList.remove('locked');
        lock.remove();
        document.removeEventListener('keydown', onKey);
      }, 350);
    }

    function wrong() {
      busy = true;
      title.textContent = 'Código incorrecto';
      dotsBox.classList.add('shake');
      if (navigator.vibrate) navigator.vibrate(120);
      setTimeout(function () {
        dotsBox.classList.remove('shake');
        value = '';
        busy = false;
        paint();
      }, 450);
    }

    function press(d) {
      if (busy || value.length >= CODE.length) return;
      if (!value.length) title.textContent = 'Introduce el código';
      value += d;
      paint();
      if (value.length === CODE.length) {
        if (value === CODE) {
          busy = true;
          setTimeout(open, 120);
        } else {
          setTimeout(wrong, 120);
        }
      }
    }

    function back() {
      if (busy || !value.length) return;
      value = value.slice(0, -1);
      paint();
    }

    function onKey(e) {
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        press(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        back();
      }
    }

    lock.addEventListener('click', function (e) {
      var k = e.target.closest('[data-key]');
      if (k) press(k.getAttribute('data-key'));
    });
    del.addEventListener('click', back);
    document.addEventListener('keydown', onKey);
    paint();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
