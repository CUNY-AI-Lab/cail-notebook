const lum=h=>{const c=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2]};
const cr=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return ((x+0.05)/(y+0.05)).toFixed(2)};
const L={canvas:"#eef1f6",s1:"#f6f8fb",s2:"#ffffff",s3:"#e4e9f2",ink:"#171b26",ink2:"#4a5266",accent:"#003da5",accentStrong:"#002d72",accentSoft:"#e1e9f9",field:"#737d94",danger:"#a12633",dangerSoft:"#fbeaec",ok:"#1a6537",okSoft:"#e3f3e8",warnInk:"#5c4200",warnSoft:"#fff3d6",mark:"#ffe9a3",
 kSum:"#e1e9f9",kSumInk:"#002d72",kGuide:"#dcf1ee",kGuideInk:"#0b4f47",kFaq:"#ebe5f8",kFaqInk:"#44297f",kTime:"#fbecd2",kTimeInk:"#6b4300",kQuiz:"#e3f3e8",kQuizInk:"#1a5a32"};
const D={canvas:"#0e1219",s1:"#151a24",s2:"#1b2130",s3:"#262e40",ink:"#e9edf5",ink2:"#aab4c8",accent:"#9dbcff",accentFill:"#a9c4ff",onAccent:"#0a1a3d",accentSoft:"#1f2d4d",field:"#7d88a1",danger:"#ff9aa5",dangerSoft:"#3a1a20",ok:"#7fd69b",okSoft:"#14301f",warnInk:"#f3d58a",warnSoft:"#332708",mark:"#5a4700",
 kSum:"#1f2d4d",kSumInk:"#b9ceff",kGuide:"#12332f",kGuideInk:"#8fdccf",kFaq:"#2a2146",kFaqInk:"#cdbcf7",kTime:"#35280c",kTimeInk:"#f1cf8b",kQuiz:"#14301f",kQuizInk:"#93dcaa"};
const rows=(n,T,white)=>[["ink/s2",T.ink,T.s2],["ink/s1",T.ink,T.s1],["ink/canvas",T.ink,T.canvas],["ink/s3",T.ink,T.s3],["ink2/s2",T.ink2,T.s2],["ink2/s1",T.ink2,T.s1],["ink2/canvas",T.ink2,T.canvas],["ink2/s3",T.ink2,T.s3],["accent/s2",T.accent,T.s2],["accent/s1",T.accent,T.s1],["accent/canvas",T.accent,T.canvas],["accent/s3",T.accent,T.s3],
 n=="L"?["white/accent","#ffffff",T.accent]:["onAccent/accentFill",T.onAccent,T.accentFill],
 n=="L"?["accentStrong/accentSoft",T.accentStrong,T.accentSoft]:["accent/accentSoft",T.accent,T.accentSoft],["ink/accentSoft",T.ink,T.accentSoft],
 ["field/s2 (3:1)",T.field,T.s2],["field/s1 (3:1)",T.field,T.s1],["field/canvas",T.field,T.canvas],["accent focus/s1 (3:1)",T.accent,T.s1],["accent focus/canvas",T.accent,T.canvas],
 ["danger/s2",T.danger,T.s2],["danger/s1",T.danger,T.s1],["danger/dangerSoft",T.danger,T.dangerSoft],["ok/okSoft",T.ok,T.okSoft],["warnInk/warnSoft",T.warnInk,T.warnSoft],["ink/mark",T.ink,T.mark],["ink/warnSoft",T.ink,T.warnSoft],
 ["kSum",T.kSumInk,T.kSum],["kGuide",T.kGuideInk,T.kGuide],["kFaq",T.kFaqInk,T.kFaq],["kTime",T.kTimeInk,T.kTime],["kQuiz",T.kQuizInk,T.kQuiz]];
for(const [n,T] of [["L",L],["D",D]]){console.log(n);for(const [k,a,b] of rows(n,T))console.log("  ",k.padEnd(28),a,b,cr(a,b))}
console.log("current: border #d5dae3 on white",cr("#d5dae3","#ffffff"),"muted #535b6e on bg",cr("#535b6e","#f5f6f8"), "disabled primary (0.55 of #003da5 on white ~ #738fcb) white text", cr("#ffffff","#738fcb"));
