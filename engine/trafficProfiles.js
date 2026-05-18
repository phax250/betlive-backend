// engine/trafficProfiles.js — Profils de trafic selon l'heure réelle
function getTrafficProfile() {
  const now = new Date();
  const h   = now.getHours() + now.getMinutes() / 60;
  const dow = now.getDay();
  const isWeekend = dow === 0 || dow === 6;
  const days = ['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'];

  let p;
  if (!isWeekend) {
    if      (h < 5.5)  p = { name:'Nuit profonde',  icon:'🌙', color:'#7c6fcd', intensity:0.05, countProbs:[0.75,0.20,0.05], colorProbs:[0.35,0.30,0.05,0.30], typeProbs:[0.40,0.05,0.25,0.30], dur:45 };
    else if (h < 7)    p = { name:'Aube',            icon:'🌅', color:'#f5a442', intensity:0.25, countProbs:[0.55,0.35,0.10], colorProbs:[0.30,0.30,0.08,0.32], typeProbs:[0.45,0.10,0.15,0.30], dur:35 };
    else if (h < 9.5)  p = { name:'Rush Matin',      icon:'🚗', color:'#ff3b5c', intensity:0.95, countProbs:[0.05,0.30,0.65], colorProbs:[0.32,0.32,0.10,0.26], typeProbs:[0.80,0.05,0.10,0.05], dur:18 };
    else if (h < 12)   p = { name:'Matinée',         icon:'☀️', color:'#f5c842', intensity:0.55, countProbs:[0.25,0.50,0.25], colorProbs:[0.30,0.30,0.10,0.30], typeProbs:[0.60,0.10,0.12,0.18], dur:28 };
    else if (h < 14)   p = { name:'Déjeuner',        icon:'🍽️', color:'#ff9a3c', intensity:0.70, countProbs:[0.15,0.45,0.40], colorProbs:[0.28,0.28,0.12,0.32], typeProbs:[0.55,0.22,0.15,0.08], dur:22 };
    else if (h < 17)   p = { name:'Après-midi',      icon:'🌤️', color:'#00e5ff', intensity:0.50, countProbs:[0.28,0.48,0.24], colorProbs:[0.30,0.28,0.10,0.32], typeProbs:[0.62,0.12,0.14,0.12], dur:30 };
    else if (h < 18)   p = { name:'Pré-Rush Soir',   icon:'⚡', color:'#ff7c3c', intensity:0.80, countProbs:[0.10,0.38,0.52], colorProbs:[0.31,0.30,0.10,0.29], typeProbs:[0.72,0.08,0.12,0.08], dur:20 };
    else if (h < 20)   p = { name:'Rush Soir',       icon:'🚗', color:'#ff3b5c', intensity:1.00, countProbs:[0.03,0.22,0.75], colorProbs:[0.33,0.32,0.09,0.26], typeProbs:[0.82,0.04,0.10,0.04], dur:15 };
    else if (h < 23)   p = { name:'Soirée',          icon:'🌆', color:'#a78bfa', intensity:0.35, countProbs:[0.45,0.40,0.15], colorProbs:[0.28,0.25,0.15,0.32], typeProbs:[0.65,0.08,0.20,0.07], dur:38 };
    else               p = { name:'Nuit tardive',    icon:'🌙', color:'#7c6fcd', intensity:0.12, countProbs:[0.70,0.25,0.05], colorProbs:[0.30,0.25,0.10,0.35], typeProbs:[0.45,0.05,0.30,0.20], dur:42 };
  } else {
    if      (h < 9)    p = { name:'Weekend Matin',   icon:'😴', color:'#7c6fcd', intensity:0.08, countProbs:[0.80,0.17,0.03], colorProbs:[0.25,0.28,0.10,0.37], typeProbs:[0.35,0.30,0.15,0.20], dur:48 };
    else if (h < 13)   p = { name:'Weekend Shop',    icon:'🛍️', color:'#f5c842', intensity:0.50, countProbs:[0.30,0.48,0.22], colorProbs:[0.27,0.28,0.12,0.33], typeProbs:[0.50,0.30,0.12,0.08], dur:28 };
    else if (h < 20)   p = { name:'Weekend Soir',    icon:'🎉', color:'#ff9a3c', intensity:0.60, countProbs:[0.20,0.50,0.30], colorProbs:[0.28,0.26,0.15,0.31], typeProbs:[0.60,0.15,0.18,0.07], dur:25 };
    else               p = { name:'Weekend Nuit',    icon:'🎊', color:'#a78bfa', intensity:0.20, countProbs:[0.55,0.35,0.10], colorProbs:[0.25,0.22,0.18,0.35], typeProbs:[0.55,0.05,0.35,0.05], dur:40 };
  }
  p.time = now.toLocaleTimeString('fr-FR', { hour:'2-digit', minute:'2-digit' });
  p.day  = days[dow];
  p.isWeekend = isWeekend;
  return p;
}

module.exports = { getTrafficProfile };
