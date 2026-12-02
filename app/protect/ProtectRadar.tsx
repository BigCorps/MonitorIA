"use client";

// Adapted from the supplied ProtectRadar.jsx and ExemploProtectRadar.jsx.
// Demo only: no network scanning, account data or actual notifications.
import { useEffect, useId, useRef, useState } from "react";
import landing from "@/src/components/landing/landing.module.css";
import styles from "./protect-landing.module.css";

const colors = { teal: "#2FE0A6", red: "#F0525A", redDim: "#B9777B", gold: "#F2C14E", text: "#FFFFFF", paper: "#04140F" };
const devices = [
  { name: "Computador", icon: "monitor", angle: -88 },
  { name: "Caixa 1", icon: "pos", angle: -35 },
  { name: "Caixa 2", icon: "pos", angle: 28 },
  { name: "Impressora", icon: "printer", angle: 88 },
  { name: "Totem", icon: "totem", angle: 150 },
  { name: "Tablet", icon: "tablet", angle: -148 },
] as const;
const R_OUTER = 280, R_MID = 190, R_INNER = 95, START = -90, PERIOD = 4;
const mod = (a: number, b: number) => ((a % b) + b) % b;
const rad = (d: number) => d * Math.PI / 180;

function Icon({ type, color }: { type: string; color: string }) {
  const s = { fill: "none", stroke: color, strokeWidth: 3, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (type) {
    case "monitor": return <g {...s}><rect x={-23} y={-19} width={46} height={31} rx={4}/><path d="M0 12 V19 M-10 19 H10"/></g>;
    case "pos": return <g {...s}><rect x={-14} y={-23} width={28} height={46} rx={6}/><rect x={-8.5} y={-17} width={17} height={12} rx={2} fill={color} stroke="none"/>{[-6,0,6].map(x => [2,8,14].map(y => <circle key={x+":"+y} cx={x} cy={y} r={1.9} fill={color} stroke="none"/>))}</g>;
    case "printer": return <g {...s}><path d="M-12 -10 V-20 H12 V-10"/><rect x={-22} y={-10} width={44} height={19} rx={4}/><rect x={-13} y={2} width={26} height={16} rx={2} fill={colors.paper}/><path d="M-7 8 H7 M-7 13 H4"/></g>;
    case "totem": return <g {...s}><rect x={-12} y={-25} width={24} height={50} rx={4}/><rect x={-7} y={-20} width={14} height={15} rx={2} fill={color} stroke="none"/></g>;
    case "tablet": return <g {...s}><rect x={-16} y={-21} width={32} height={42} rx={5}/><circle cy={14} r={2} fill={color} stroke="none"/></g>;
    default: return <g {...s}><rect x={-24} y={-4} width={48} height={17} rx={4}/><path d="M-13 -4 L-18 -21 M13 -4 L18 -21"/></g>;
  }
}
function Pill({ y, text, bg, color }: { y: number; text: string; bg: string; color: string }) {
  const w = text.length * 8.4 + 26;
  return <g transform={"translate(0 "+y+")"}><rect x={-w/2} y={-13} width={w} height={26} rx={13} fill={bg}/><text y={5} textAnchor="middle" fontSize={14} fontWeight={800} fill={color}>{text}</text></g>;
}

function computeFrame(t: number) {
  const loop = PERIOD * 3, sweep = START + 360 * mod(t, PERIOD) / PERIOD;
  const tOff = PERIOD + mod(devices[1].angle - START, 360) / 360 * PERIOD;
  const rel = mod(mod(t, loop) - tOff, loop), checkWin = 0.12 * PERIOD;
  const status = rel < PERIOD ? (rel >= PERIOD - checkWin ? "offline-checking" : "offline") :
    rel < PERIOD * 1.7 ? "reconnected" : rel >= loop - checkWin ? "checking" : "ok";
  return { sweep, status, rel };
}

export function ProtectRadar() {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const ref = useRef<SVGSVGElement>(null);
  const [t, setT] = useState(PERIOD * .2);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(motion.matches);
    sync();
    motion.addEventListener("change", sync);
    return () => motion.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (paused || reduced || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0, last = performance.now(), visible = false;
    const tick = (now: number) => {
      const dt = Math.min((now-last)/1000,.1);
      last = now;
      setT(prev => mod(prev+dt, PERIOD*3));
      raf = requestAnimationFrame(tick);
    };
    const update = () => {
      cancelAnimationFrame(raf);
      if (visible && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(tick); }
    };
    let observer: IntersectionObserver | undefined;
    if (ref.current && "IntersectionObserver" in window) {
      observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); });
      observer.observe(ref.current);
    } else { visible = true; update(); }
    document.addEventListener("visibilitychange", update);
    return () => { cancelAnimationFrame(raf); observer?.disconnect(); document.removeEventListener("visibilitychange", update); };
  }, [paused, reduced]);
  const {sweep,status,rel} = computeFrame(reduced ? PERIOD*.2 : t);
  const id = (key: string) => key+"-"+uid;
  const url = (key: string) => "url(#"+id(key)+")";
  const pulse = mod(t,PERIOD)/PERIOD;
  const offline = status.startsWith("offline");
  const online = status === "reconnected";
  const checking = status === "checking";
  return <figure className={styles.radarPanel} aria-label="Demonstração ilustrativa do monitoramento Protect">
    <div className={landing.mediaBar}><b>Radar · Rede do estabelecimento</b><span>DEMONSTRAÇÃO</span></div>
    <div className={styles.radarCanvas}>
      <svg ref={ref} viewBox="-320 -320 640 640" role="img" aria-label="Ilustração de seis aparelhos conectados ao roteador; a maquininha Caixa 1 fica ausente e depois retorna.">
        <defs>
          <radialGradient id={id("sw")} gradientUnits="userSpaceOnUse" cx={0} cy={0} r={R_OUTER}><stop offset="0" stopColor={colors.teal} stopOpacity={.25}/><stop offset="1" stopColor={colors.teal}/></radialGradient>
          <radialGradient id={id("disc")} gradientUnits="userSpaceOnUse" cx={0} cy={0} r={R_OUTER}><stop offset="0" stopColor={colors.teal} stopOpacity={.1}/><stop offset="1" stopColor={colors.teal} stopOpacity={.02}/></radialGradient>
          <clipPath id={id("clip")}><circle r={R_OUTER}/></clipPath>
        </defs>
        <circle r={R_OUTER} fill={url("disc")}/>
        {[R_OUTER,R_MID,R_INNER].map(r => <circle key={r} r={r} fill="none" stroke={colors.teal} strokeOpacity={.3} strokeWidth={1.5}/>)}
        <path d="M0 -280 V280 M-280 0 H280" stroke={colors.teal} strokeOpacity={.12}/>
        <circle r={40+(R_OUTER-40)*pulse} fill="none" stroke={colors.teal} strokeWidth={2} strokeOpacity={.22*(1-pulse)}/>
        <g clipPath={url("clip")} transform={"rotate("+sweep+")"}>
          {Array.from({length:36},(_,i) => {const a=rad(-(i+1)*2); return <path key={i} d={"M0 0 L"+R_OUTER*Math.cos(a)+" "+R_OUTER*Math.sin(a)+" A280 280 0 0 1 280 0 Z"} fill={url("sw")} opacity={.024}/>;})}
          <line x1={0} y1={0} x2={R_OUTER} y2={0} stroke={colors.teal} strokeWidth={2.5} strokeOpacity={.9}/>
        </g>
        <circle r={42} fill={colors.teal} fillOpacity={.07}/><g transform="translate(0 2)"><Icon type="router" color={colors.text}/></g>
        {devices.map(d => {
          const x=R_MID*Math.cos(rad(d.angle)), y=R_MID*Math.sin(rad(d.angle));
          const st=d.name==="Caixa 1"?status:"ok", off=st.startsWith("offline"), back=st==="reconnected", check=st==="checking"||st==="offline-checking";
          const dist=mod(sweep-d.angle,360), glow=dist<80?Math.pow(1-dist/80,1.5):0, color=off?colors.red:colors.teal;
          return <g key={d.name} transform={"translate("+x+" "+y+")"}>
            {off && [mod(rel,1),mod(rel+.5,1)].map((p,i)=><circle key={i} r={36+34*p} fill="none" stroke={colors.red} strokeWidth={2} strokeOpacity={.7*(1-p)}/>)}
            <circle r={36} fill={color} fillOpacity={off?.16:.08+.22*glow} stroke={back?colors.teal:"none"} strokeWidth={2}/>
            <Icon type={d.icon} color={color}/>
            <text y={54} textAnchor="middle" fontSize={21} fontWeight={800} fill={off?colors.redDim:colors.text}>{d.name}</text>
            {check && <text y={-50} textAnchor="middle" fontSize={16} fontWeight={800} fill={colors.gold}>Verificando…</text>}
            {off&&!check&&<Pill y={-54} text="Ausente" bg={colors.red} color="#FFFFFF"/>}
            {back&&<Pill y={-54} text="Reconectado" bg={colors.teal} color={colors.paper}/>}
          </g>;
        })}
      </svg>
    </div>
    <div className={styles.radarBottom}>
      <div className={styles.demoMessage} data-state={offline?"offline":online?"online":"normal"}>
        <span className={styles.demoLabel}>{offline?"Exemplo de aviso · Ausência":online?"Exemplo de aviso · Retorno":checking?"Verificando presença":"Exemplo de monitoramento"}</span>
        <strong>{offline?"Caixa 1 deixou de ser detectada":online?"Caixa 1 voltou a ser detectada":"Aparelhos presentes na rede"}</strong>
        <p>{offline?"Verifique se o equipamento permanece no local.":online?"A comunicação com o aparelho foi restabelecida.":"Quando um aparelho fica ausente, você pode receber um aviso."}</p>
      </div>
      <figcaption className={styles.demoCaption}><span>Simulação ilustrativa, não é uma leitura real da sua rede.</span>{!reduced&&<button type="button" onClick={()=>setPaused(v=>!v)}>{paused?"Reproduzir":"Pausar"} animação</button>}</figcaption>
    </div>
  </figure>;
}
