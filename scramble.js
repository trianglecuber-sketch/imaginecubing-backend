// ─── WCA-Style Scramble Generator ────────────────────────────────────────────
// Generates scrambles following WCA regulations for each event

const SUFFIXES = ['', "'", '2'];

// 3x3x3 - 20 moves
function gen3x3() {
  const faces = ['U', 'D', 'L', 'R', 'F', 'B'];
  const opposites = { U:'D', D:'U', L:'R', R:'L', F:'B', B:'F' };
  const moves = [];
  let last = '', secondLast = '';
  for (let i = 0; i < 20; i++) {
    let face;
    do {
      face = faces[Math.floor(Math.random() * faces.length)];
    } while (face === last || (face === opposites[last] && face === secondLast));
    secondLast = last;
    last = face;
    moves.push(face + SUFFIXES[Math.floor(Math.random() * 3)]);
  }
  return moves.join(' ');
}

// 2x2x2 - 11 moves (only U, F, R)
function gen2x2() {
  const faces = ['U', 'F', 'R'];
  const moves = [];
  let last = '';
  for (let i = 0; i < 11; i++) {
    let face;
    do { face = faces[Math.floor(Math.random() * faces.length)]; }
    while (face === last);
    last = face;
    moves.push(face + SUFFIXES[Math.floor(Math.random() * 3)]);
  }
  return moves.join(' ');
}

// 4x4x4 - 40 moves
function gen4x4() {
  const faces = ['U', 'D', 'L', 'R', 'F', 'B'];
  const wide = ['Uw', 'Dw', 'Lw', 'Rw', 'Fw', 'Bw'];
  const all = [...faces, ...wide];
  const opposites = { U:'D',D:'U',L:'R',R:'L',F:'B',B:'F',Uw:'Dw',Dw:'Uw',Lw:'Rw',Rw:'Lw',Fw:'Bw',Bw:'Fw' };
  const faceGroup = m => m.replace('w','');
  const moves = [];
  let last = '', secondLast = '';
  for (let i = 0; i < 40; i++) {
    let m;
    do { m = all[Math.floor(Math.random() * all.length)]; }
    while (faceGroup(m) === faceGroup(last) || (faceGroup(m) === faceGroup(opposites[last] || '') && faceGroup(m) === faceGroup(secondLast)));
    secondLast = last; last = m;
    moves.push(m + SUFFIXES[Math.floor(Math.random() * 3)]);
  }
  return moves.join(' ');
}

// 5x5x5 - 60 moves
function gen5x5() {
  const all = ['U','D','L','R','F','B','Uw','Dw','Lw','Rw','Fw','Bw','3Uw','3Dw','3Lw','3Rw','3Fw','3Bw'];
  const moves = [];
  let last = '';
  for (let i = 0; i < 60; i++) {
    let m;
    do { m = all[Math.floor(Math.random() * all.length)]; }
    while (m === last);
    last = m;
    moves.push(m + SUFFIXES[Math.floor(Math.random() * 3)]);
  }
  return moves.join(' ');
}

// One-Handed - same as 3x3
function genOH() { return gen3x3(); }

// Clock - WCA format
function genClock() {
  const pins = ['UR','DR','DL','UL','U','R','D','L','ALL'];
  const moves = [];
  pins.forEach(p => {
    const dir = Math.random() > 0.5 ? '+' : '-';
    const n = Math.floor(Math.random() * 6) + 1;
    moves.push(`${p}${dir}${n}`);
  });
  return moves.join(' ');
}

function generateScramble(event) {
  switch (event) {
    case '2x2':  return gen2x2();
    case '3x3':  return gen3x3();
    case '4x4':  return gen4x4();
    case '5x5':  return gen5x5();
    case 'OH':   return genOH();
    case 'Clock': return genClock();
    default:     return gen3x3();
  }
}

module.exports = { generateScramble };
