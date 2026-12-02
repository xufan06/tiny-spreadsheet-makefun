import{mkdirSync as k,readdirSync as d,readFileSync as f,writeFileSync as w}from'node:fs';
const E=process.env,I=E.MAKEFUN_INPUT_DIR??'/input',O=E.MAKEFUN_OUTPUT_DIR??'/output';
const iE=v=>!!v&&typeof v=='object'&&'e'in v,TH=c=>{throw{e:c}},NA='#N/A',RF='#REF!',NM='#NUM!',DV='#DIV/0!',NE='#NAME?';
function co(v,m){
if(iE(v))throw v;
const t=typeof v;
if(t=='number')return[v,''+(+v.toPrecision(15)),v!=0][m];
if(t=='boolean')return[+v,v?'TRUE':'FALSE',v][m];
if(v===null)return[0,'',false][m];
if(t!='string')V();
if(m==1)return v;
if(m==2){
const s=v.toUpperCase();return s=='TRUE'?true:s=='FALSE'?false:V();
}
const s=v.trim(),p=s.endsWith('%'),q=p?s.slice(0,-1):s;
if(!q||/[^0-9.eE+-]/.test(q))V();
return+q!==+q?V():p?+q/100:+q;
}
const V=()=>TH('#VALUE!'),ti=v=>Math.trunc(co(v,0)),rf=(c,r)=>String.fromCharCode(65+c)+r;
let C,M,X;
function load(x){
C={};M={};X={};let R;
for(const L of x.split('\n')){
if(!L)continue;
const[g,s]=L.split('\t');
C[g]=s[0]=='='?{f:(T=TZ(s.slice(1)),p=0,cur=R=[],PB(0)),refs:R}:s[0]=="'"?{v:s.slice(1)}:s=='TRUE'||s=='FALSE'?{v:s=='TRUE'}:/^-?\d+(\.\d+)?$/.test(s)?{v:+s}:{v:s};
}
MC();
}
function MC(){
const J={},S={},K=[];
for(const r in C){const c=C[r];if(c.f)J[r]=c.refs.filter(x=>C[x]?.f)}
const dfs=u=>{
S[u]=1;K.push(u);
for(const v of J[u]){
if(!S[v])dfs(v);
else if(S[v]==1)for(const s of K.slice(K.indexOf(v)))X[s]=1;
}
K.pop();S[u]=2;
};
for(const r in J)if(!S[r])dfs(r);
}
function cv(r){
if(r in M)return M[r];
const c=C[r];
let v=null;
if(c){
if('v'in c)v=c.v;
else if(X[r])v={e:'#CIRC!'};
else{
try{v=ev(c.f)}catch(e){if(!iE(e))throw e;v=e}
if(Array.isArray(v))v={e:'#VALUE!'};
if(typeof v=='number'&&!isFinite(v))v={e:NM};
}
}
M[r]=v;return v;
}
const CA=(c,r)=>{const v=cv(rf(c,r));return iE(v)?TH(v.e):v};
function TZ(s){
const T=[],R=/(\s+)|\d+(?:\.\d+)?|"((?:[^"]|"")*)"|([A-Za-z$][A-Za-z0-9$]*)|<=|>=|<>|./g;let m;
while(m=R.exec(s)){
if(m[1])continue;
const w=m[0];
T.push(m[2]!=null?['"',m[2].replace(/""/g,'"')]:m[3]!=null?['w',w]:/^\d/.test(w)?['#',+w]:w);
}
return T;
}
let T,p,cur,LV=[['=','<>','<','>','<=','>='],['&'],['+','-'],['*','/'],['^']];
function PB(v){
if(v==6)return T[p]=='-'?(p++,['u',PB(6)]):T[p]=='+'?(p++,PB(6)):PP();
let l=PB(v+1);
if(v==5){while(T[p]=='%')p++,l=['%',l];return l}
while(LV[v].includes(T[p]))l=['o',T[p++],l,PB(v+1)];
return l;
}
const REFM=/^\$?([A-Z])\$?(\d+)$/;
function PP(){
const t=T[p++];
if(t=='('){const v=PB(0);p++;return v}
if(!Array.isArray(t))return['e',NE];
if(t[0]!=='w')return t;
const u=t[1].toUpperCase();
if(T[p]=='('){
p++;const G=[];
if(T[p]!=')')do{G.push(PB(0))}while(T[p]==','&&++p);
p++;
return['f',u,G];
}
if(u=='TRUE'||u=='FALSE')return['b',u=='TRUE'];
const m=REFM.exec(u);if(!m)return['e',NE];
const c=m[1].charCodeAt(0)-65,r=+m[2];
if(r<1||r>999)return['e',RF];
if(T[p]==':'){
p++;const z=T[p++];
const y=Array.isArray(z)&&z[0]=='w'?REFM.exec(z[1].toUpperCase()):null;
if(!y)return['e',RF];
const x=y[1].charCodeAt(0)-65,w=+y[2];
const a=c<x?c:x,b=r<w?r:w,d=c>x?c:x,e=r>w?r:w;
for(let rr=b;rr<=e;rr++)for(let cc=a;cc<=d;cc++)cur.push(rf(cc,rr));
return['g',a,b,d,e];
}
cur.push(rf(c,r));return['r',c,r];
}
function ev(n){
const k=n[0];
if(k=='o'){
const op=n[1],l=ev(n[2]),r=ev(n[3]);
if(op=='&')return co(l,1)+co(r,1);
if('+-*/^'.includes(op)){
const a=co(l,0),b=co(r,0);
const v=op=='+'?a+b:op=='-'?a-b:op=='*'?a*b:op=='/'?(b==0?TH(DV):a/b):a==0&&b==0?TH(NM):a==0&&b<0?TH(DV):Math.pow(a,b);
if(v*0!=0)TH(NM);
return v;
}
const c=cp(l,r);
return op=='='?c==0:op=='<>'?c!=0:op=='<'?c<0:op=='>'?c>0:op=='<='?c<=0:c>=0;
}
return"#\"b".includes(k)?n[1]:k=='e'?TH(n[1]):k=='r'?CA(n[1],n[2]):k=='g'?CO(n):k=='u'?-co(ev(n[1]),0):k=='%'?co(ev(n[1]),0)/100:FN(n[1],n[2]);
}
function cp(a,b){
const z=(v,o)=>v===null?[0,'',false][typeof o=='number'?0:typeof o=='string'?1:2]:v;
a=z(a,b);b=z(b,a);
const rk=v=>typeof v=='number'?0:typeof v=='string'?1:2,x=rk(a),y=rk(b);
if(x!=y)return x<y?-1:1;
if(x==0)return a<b?-1:a>b?1:0;
if(x==1){const u=a.toLowerCase(),w=b.toLowerCase();return u<w?-1:u>w?1:0}
return a==b?0:a?1:-1;
}
function LK(L,v,t){
let res=-1;
for(let i=0;i<L.length;i++){
const c=L[i];
if(c===null||iE(c)||typeof c!=typeof v)continue;
const d=cp(c,v);
if(t==0){if(d==0)return i}
else if(d*t>0)break;
else res=i;
}
return res;
}
const rc=a=>a[0]=='r'||a[0]=='g',CO=a=>{
const o=[];
for(let r=a[2];r<=(a[4]??a[2]);r++)for(let c=a[1];c<=(a[3]??a[1]);c++)o.push(cv(rf(c,r)));
return o;
};
const ck=c=>c||V();
function FN(N,A){
switch(N){
case'SUM':case'AVERAGE':case'MIN':case'MAX':case'COUNT':case'CONCAT':{
ck(A.length);
const iC=N=='CONCAT',iN=N=='COUNT',S=[];
let o='',k=0;
const cb=(v,w)=>{
if(w&&iE(v)){if(!iN)TH(v.e)}
else if(iC)o+=co(v,1);
else if(iN){
if(typeof v=='number'||!w&&typeof v=='boolean')k++;
else if(!w&&typeof v=='string'){try{co(v,0);k++}catch(e){if(!iE(e))throw e}}
}
else if(w){if(typeof v=='number')S.push(v)}
else S.push(co(v,0));
};
for(const a of A)if(rc(a))for(const c of CO(a))cb(c,1);
else{let v;try{v=ev(a)}catch(e){if(!iE(e))throw e;v=e}cb(v,0)}
if(iC)return o;if(iN)return k;
const s=S.reduce((x,y)=>x+y,0);if(s*0!=0)TH(NM);
return N=='SUM'?s:N=='AVERAGE'?(S.length?s/S.length:TH(DV)):S.length?(N=='MIN'?Math.min:Math.max)(...S):0;
}
case'IF':
ck(A.length==2||A.length==3);return co(ev(A[0]),2)?ev(A[1]):A.length==3?ev(A[2]):false;
case'VLOOKUP':case'MATCH':case'INDEX':{
const md=N[0];
ck(A.length==(md=='V'?3:2)||A.length==(md=='V'?4:3));
let t=A[md=='I'?0:1],v,y=1,c=0;
if(md!='I'){v=ev(A[0]);if(Array.isArray(v))V();if(v===null)TH(NA)}
if(!rc(t))V();
const[c1,r1,c2,r2]=[t[1],t[2],t[3]??t[1],t[4]??t[2]];
if(md!='I'){
if(md=='M'){
if(A.length==3){const n=ti(ev(A[2]));y=n>0?1:n<0?-1:0}
if(r2>r1&&c2>c1)TH(NA);
}else{
c=ti(ev(A[2]));
if(A.length==4&&!co(ev(A[3]),2))y=0;
if(c<1)V();
if(c>c2-c1+1)TH(RF);
}
const i=LK(md=='V'?CO(['g',c1,r1,c1,r2]):CO(t),v,y);
if(i<0)TH(NA);
return md=='V'?CA(c1+c-1,r1+i):i+1;
}
let w=ti(ev(A[1]));c=1;
if(A.length==3)c=ti(ev(A[2]));
else if(r1==r2&&c2>c1){c=w;w=1}
if(w<1||c<1)V();
if(w>r2-r1+1||c>c2-c1+1)TH(RF);
return CA(c1+c-1,r1+w-1);
}
case'LEFT':case'RIGHT':case'LEN':{
ck(A.length==1||N!='LEN'&&A.length==2);
const s=co(ev(A[0]),1);
if(N=='LEN')return s.length;
const n=A.length==2?ti(ev(A[1])):1;
if(n<0)V();
return N=='LEFT'?s.slice(0,n):n?s.slice(-n):'';
}
case'DATE':case'YEAR':case'MONTH':case'DAY':{
if(N=='DATE'){
ck(A.length==3);
const y=ti(ev(A[0])),m=ti(ev(A[1])),d=ti(ev(A[2]));
if(y<1900||y>9999)TH(NM);
const s=(Date.UTC(y,m-1,d)-D0)/864e5;
return s<61||s>2958465?TH(NM):s;
}
ck(A.length==1);
const s=Math.floor(co(ev(A[0]),0));
if(s<61||s>2958465)TH(NM);
const q=new Date(D0+s*864e5);
return N=='YEAR'?q.getUTCFullYear():N=='MONTH'?q.getUTCMonth()+1:q.getUTCDate();
}
}
TH(NE);
}
const D0=Date.UTC(1899,11,30),fmt=v=>iE(v)?v.e:v===null?'0':typeof v=='boolean'?(v?'TRUE':'FALSE'):typeof v=='number'?''+v:JSON.stringify(v);
for(const g of d(I)){
load(f(I+'/'+g+'/workbook.txt','utf8'));const o=Object.keys(C).filter(r=>C[r].f);
k(O+'/'+g,{recursive:true});w(O+'/'+g+'/values.txt',o.map(r=>r+'\t'+fmt(cv(r))+'\n').join(''));
}
