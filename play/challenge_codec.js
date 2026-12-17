/**
 * ChallengeLinkCodec — Codificador y decodificador de enlaces de reto 1v1 interactivo para Gazapo.
 * Funciona de forma idéntica en Web, iOS y Android.
 */
(function(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChallengeLinkCodec = factory();
  }
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  const DEFAULT_BASE_URL = 'https://jaime312.github.io/play';

  // Sanitizar apodo/nombre: primer nombre o alias público, sin HTML, sin emails/IDs, máx 20 caracteres
  function sanitizeName(raw) {
    if (!raw) return 'Un rival';
    let str = String(raw).trim();
    // Eliminar etiquetas HTML o scripts para evitar XSS
    str = str.replace(/<[^>]*>/g, '');
    // Si contiene email o ID sensible, usar solo la parte anterior
    if (str.includes('@')) {
      str = str.split('@')[0];
    }
    // Truncar a 20 caracteres respetando grafemas/emojis
    if (str.length > 20) {
      str = str.slice(0, 20).trim();
    }
    return str || 'Un rival';
  }

  // Sanitizar puzzle ID: solo caracteres seguros de URL
  function sanitizePuzzleId(raw) {
    if (!raw) return null;
    const str = String(raw).trim();
    const clean = str.replace(/[^a-zA-Z0-9_-]/g, '');
    return clean.slice(0, 64) || null;
  }

  // Sanitizar tiempo en segundos
  function sanitizeSeconds(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = parseFloat(String(raw).replace(',', '.'));
    if (isNaN(num) || num <= 0) return null;
    // Acotar entre 0.1 y 999.9 segundos con 1 decimal
    return Math.min(999.9, Math.max(0.1, Math.round(num * 10) / 10));
  }

  // Sanitizar intentos
  function sanitizeAttempts(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = parseInt(raw, 10);
    if (isNaN(num)) return null;
    return Math.min(5, Math.max(1, num));
  }

  const ChallengeLinkCodec = {
    DEFAULT_BASE_URL,

    encode(opts) {
      opts = opts || {};
      const puzzleId = sanitizePuzzleId(opts.puzzleId || opts.p);
      if (!puzzleId) {
        throw new Error('ChallengeLinkCodec.encode requires a valid puzzleId');
      }

      const name = sanitizeName(opts.challengerName || opts.ref || opts.name);
      const seconds = sanitizeSeconds(opts.seconds != null ? opts.seconds : opts.t);
      const attempts = sanitizeAttempts(opts.attempts != null ? opts.attempts : opts.a);
      const baseUrl = opts.baseUrl || DEFAULT_BASE_URL;

      const params = new URLSearchParams();
      params.set('p', puzzleId);
      params.set('ref', name);
      if (seconds !== null) {
        params.set('t', seconds.toFixed(1));
      }
      if (attempts !== null) {
        params.set('a', String(attempts));
      }

      const sep = baseUrl.includes('?') ? '&' : '?';
      return baseUrl + sep + params.toString();
    },

    decode(urlOrSearch) {
      if (!urlOrSearch) {
        return {
          isValid: false,
          puzzleId: null,
          challengerName: 'Un rival',
          challengerTime: null,
          challengerAttempts: null,
          hasChallengerTime: false,
          rawUrl: ''
        };
      }

      const raw = String(urlOrSearch).trim();
      let params = null;

      try {
        if (raw.startsWith('?') || raw.startsWith('&')) {
          params = new URLSearchParams(raw);
        } else if (raw.includes('?')) {
          const qPart = raw.split('?')[1].split('#')[0];
          params = new URLSearchParams(qPart);
        } else if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('gazapo://')) {
          const u = new URL(raw, 'https://jaime312.github.io');
          params = u.searchParams;
        } else {
          params = new URLSearchParams(raw);
        }
      } catch (_) {
        params = new URLSearchParams();
      }

      const rawP = params.get('p') || params.get('puzzle') || params.get('video') || params.get('id') || params.get('challenge');
      const rawRef = params.get('ref') || params.get('challenger') || params.get('from') || params.get('name');
      const rawT = params.get('t') || params.get('time') || params.get('sec') || params.get('ref_time');
      const rawA = params.get('a') || params.get('attempts') || params.get('tries') || params.get('ref_stars');

      const puzzleId = sanitizePuzzleId(rawP);
      const challengerName = sanitizeName(rawRef);
      const challengerTime = sanitizeSeconds(rawT);
      const challengerAttempts = sanitizeAttempts(rawA);

      const isValid = Boolean(puzzleId);

      return {
        isValid: isValid,
        puzzleId: puzzleId,
        challengerName: challengerName,
        challengerTime: challengerTime,
        challengerAttempts: challengerAttempts,
        hasChallengerTime: challengerTime !== null,
        rawUrl: raw
      };
    },

    formatBannerText(challenge, lang) {
      if (!challenge) return '';
      const isEs = (lang || 'es').startsWith('es');
      const name = challenge.challengerName || (isEs ? 'Un rival' : 'A rival');
      const time = challenge.challengerTime != null ? challenge.challengerTime.toFixed(1) : null;
      const att = challenge.challengerAttempts || 1;

      if (isEs) {
        if (time != null) {
          return `⚔️ Reto de ${name}: lo pilló al ${att}.º intento en ${time}s`;
        }
        return `⚔️ ¡${name} te reta a encontrar el gazapo!`;
      } else {
        if (time != null) {
          return `⚔️ ${name}'s challenge: spotted in ${time}s (try #${att})`;
        }
        return `⚔️ ${name} challenges you to spot the glitch!`;
      }
    },

    formatComparison(challenge, playerTimeSec, playerAttempts, playerWon, lang) {
      if (!challenge) return null;
      const isEs = (lang || 'es').startsWith('es');
      const name = challenge.challengerName || (isEs ? 'Tu rival' : 'Your rival');
      const cTime = challenge.challengerTime;
      const cAtt = challenge.challengerAttempts || 1;
      const pTime = sanitizeSeconds(playerTimeSec);
      const pAtt = sanitizeAttempts(playerAttempts) || 1;

      // Si el jugador no ganó
      if (!playerWon) {
        return {
          beatChallenger: false,
          timeDiff: null,
          title: isEs ? `😤 Te ganó ${name}` : `😤 ${name} won this round`,
          message: isEs
            ? `Se te escapó el gazapo y ${name} lo acertó. ¡Pide revancha!`
            : `You missed the glitch while ${name} found it. Ask for a rematch!`,
          piqueText: isEs
            ? `¡Oye ${name}, se me escapó por los pelos! ¿Jugamos otro reto? 🥊`
            : `Hey ${name}, almost had it! Care for a rematch? 🥊`
        };
      }

      // Si el retador no tenía tiempo registrado
      if (cTime === null) {
        return {
          beatChallenger: true,
          timeDiff: null,
          title: isEs ? `🎉 ¡Reto superado!` : `🎉 Challenge completed!`,
          message: isEs
            ? `Has completado el reto de ${name} en ${pTime}s.`
            : `You completed ${name}'s challenge in ${pTime}s.`,
          piqueText: isEs
            ? `¡${name}, me pasé tu reto en ${pTime}s! Supera esto si puedes ⚔️`
            : `${name}, beat your challenge in ${pTime}s! Top that if you can ⚔️`
        };
      }

      // Comparación directa de tiempos
      const diffNum = Math.abs(Math.round((pTime - cTime) * 10) / 10);
      const timeDiff = diffNum.toFixed(1);
      const playerWonFaster = pTime < cTime || (pTime === cTime && pAtt <= cAtt);

      if (playerWonFaster) {
        const diffMsg = diffNum > 0
          ? (isEs ? `¡Le has ganado por ${timeDiff}s!` : `You beat ${name} by ${timeDiff}s!`)
          : (isEs ? `¡Empate en tiempo con menos intentos!` : `Tied on time with fewer attempts!`);

        return {
          beatChallenger: true,
          timeDiff: diffNum,
          title: isEs ? `🏆 ¡Victoria sobre ${name}!` : `🏆 Victory over ${name}!`,
          message: diffMsg,
          piqueText: isEs
            ? `🔥 ¡Toma ya! Le he ganado a ${name} por ${timeDiff}s en Gazapo. ¿Alguien más se atreve? ⚔️`
            : `🔥 Boom! I beat ${name} by ${timeDiff}s in Gazapo. Anyone else want some? ⚔️`
        };
      } else {
        return {
          beatChallenger: false,
          timeDiff: diffNum,
          title: isEs ? `🥈 Casi lo tienes` : `🥈 So close`,
          message: isEs
            ? `${name} te sacó ${timeDiff}s — ¡pide revancha!`
            : `${name} was faster by ${timeDiff}s — ask for a rematch!`,
          piqueText: isEs
            ? `¡Oye ${name}, me has sacado ${timeDiff}s por pura suerte! ¡Pido revancha ahora mismo! ⚔️`
            : `Hey ${name}, you beat me by ${timeDiff}s by pure luck! Rematch right now! ⚔️`
        };
      }
    },

    formatSharePiqueWhatsApp(comparison, challengeUrl) {
      if (!comparison) return '';
      const text = `${comparison.piqueText}\n👉 ${challengeUrl}`;
      return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    }
  };

  return ChallengeLinkCodec;
}));
