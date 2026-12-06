import { useState, useEffect, useRef, Fragment } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { saveSimulatorSession } from '../utils/simulatorSessions';
import { getProjectById } from '../utils/projects';
import { AiRequestError, AiResponseError, callClaude, generateProspectProfile } from '../utils/anthropic';
import { LEGACY_FALLBACK_OPENINGS, buildLegacyHistory, buildLegacyOpeningRequest, validateLegacyTurn } from '../utils/legacyCharacter';
import {
  buildOutboundSystemPrompt,
  buildInboundSystemPrompt,
  buildReactivacionSystemPrompt,
} from '../utils/prompts';
import { getMode, isTerminalState, modeColor as getModeColor } from '../utils/simulatorModes';
import { pickOpeningMessage, validateScore } from '../utils/primerContacto';
import { applyCoachResult, coachingWithUrgency, startPrimerContactoTurn, urgencyOf } from '../utils/primerContactoTurn';
import { OUTCOME_LABELS, createControlState, primerContactoFinalState } from '../utils/primerContactoControl';
import { MOBILE_DRAWER_BOTTOM_CLASS, MOBILE_DRAWER_HIDDEN_CLASS } from '../utils/mobileDrawer';
import { NETWORK_ERROR_MESSAGE, isNetworkError, withNetworkRetry } from '../utils/networkRetry';

// Primer contacto: cada llamada del turno (prospecto, coaching y reintentos)
// se repite una vez si se corta la conexión (ver utils/networkRetry.js).
const primerContactoCall = withNetworkRetry(callClaude);
import FomoBar from '../components/FomoBar';
import ModeBadge from '../components/ModeBadge';
import { Send, ChevronDown, ChevronUp, Copy, Check, AlertTriangle, X, Loader2, Flag } from 'lucide-react';

const PRIMER_CONTACTO = 'primer_contacto';

// Chat turno a turno del prospecto: Haiku en vez de Sonnet (mismo modelo para
// TODO se disparó a $11 USD/24h en Anthropic). La respuesta trae
// respuesta_prospecto + 4 campos de texto de coaching (ver prompts.js), así
// que 150-250 se quedaba corto y corría el riesgo de truncar el JSON a mitad
// de sesión. Se subió de 600 a 800 tras un caso real en producción donde
// Haiku devolvió JSON malformado a mitad de un mensaje largo del setter
// ("Expected ',' or '}' after property value") — max_tokens es solo un techo
// de seguridad, no se cobra por tokens no generados, así que darle más
// margen no cuesta más que lo que el modelo realmente responde. El
// reintento automático de callClaude (ver utils/anthropic.js) es la defensa
// real contra esto; el margen extra de tokens es una segunda capa.
// Outbound, Inbound y Reactivación: cada respuesta se valida (el prospecto no
// puede salir del personaje ni llegar vacío); ver utils/legacyCharacter.js.
const CHAT_MODEL_OPTIONS = { model: 'haiku', maxTokens: 800, operation: 'simulator_turn', validate: validateLegacyTurn };

const buildSystemPrompt = (mode, project, prospectProfile) => {
  if (mode === 'outbound') return buildOutboundSystemPrompt(project, prospectProfile);
  if (mode === 'inbound') return buildInboundSystemPrompt(project, prospectProfile);
  return buildReactivacionSystemPrompt(project, prospectProfile);
};

const formatTime = () => {
  const d = new Date();
  return d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
};

const CopyButton = ({ text }) => {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    if (navigator.vibrate) navigator.vibrate(50);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button onClick={copy} className="flex items-center gap-1 text-xs text-text-secondary hover:text-accent-coral transition-colors mt-2 bg-bg-input px-3 py-1.5 rounded-lg">
      {copied ? <Check size={12} className="text-green-400" /> : <Copy size={12} />}
      {copied ? 'Copiado!' : 'Copiar mensaje'}
    </button>
  );
};

const ScoreBadge = ({ score }) => {
  // null = turno sin puntuación válida (solo ocurre en Primer contacto).
  if (score === null) return null;
  const color = score >= 8 ? '#1D9E75' : score >= 5 ? '#C9920A' : '#DC2626';
  return (
    <span className="text-xs font-bold px-2 py-0.5 rounded-full animate-score" style={{ backgroundColor: color + '20', color }}>
      {score}/10
    </span>
  );
};

// Compartido entre el panel lateral/drawer y la tarjeta inline en el chat —
// evita recalcular la misma lógica mode-dependiente en dos lugares.
// La métrica depende de la modalidad (simulatorModes.js); un modo desconocido
// conserva la de siempre (probabilidad de asistencia).
const getProbInfo = (mode, coaching) => {
  const probability = getMode(mode)?.probability || { key: 'probabilidad_asistencia', label: 'Probabilidad asistencia' };
  return { label: probability.label, value: coaching?.[probability.key] };
};

const CoachingPanel = ({ coaching, mode, visible, onToggle }) => {
  if (!coaching) return null;
  const { label: probLabel, value: prob } = getProbInfo(mode, coaching);

  return (
    <>
      {/* Mobile: drawer. Oculto, sale por completo de la pantalla (ver
          utils/mobileDrawer.js); se abre con el botón flotante. */}
      <div className={`fixed ${MOBILE_DRAWER_BOTTOM_CLASS} md:hidden left-0 right-0 z-40 bg-bg-card border-t-2 border-accent-coral rounded-t-2xl transition-transform duration-300 ${visible ? 'translate-y-0' : MOBILE_DRAWER_HIDDEN_CLASS}`}
        style={{ maxHeight: '60vh', overflowY: 'auto' }}
      >
        <button onClick={onToggle} className="w-full flex items-center justify-center gap-2 py-3 text-text-secondary text-sm border-b border-border-subtle">
          {visible ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          Coaching
          {coaching && <ScoreBadge score={coaching.puntuacion_mensaje} />}
        </button>
        <CoachingContent coaching={coaching} mode={mode} probLabel={probLabel} prob={prob} />
      </div>

      {/* Desktop: side panel */}
      <div className="hidden md:block w-80 flex-shrink-0">
        <div className="bg-bg-card border border-border-subtle rounded-2xl p-4 sticky top-4 max-h-[calc(100vh-120px)] overflow-y-auto">
          <div className="flex items-center justify-between mb-4">
            <span className="font-bold text-text-primary text-sm">Coaching en vivo</span>
            {coaching && <ScoreBadge score={coaching.puntuacion_mensaje} />}
          </div>
          <CoachingContent coaching={coaching} mode={mode} probLabel={probLabel} prob={prob} />
        </div>
      </div>
    </>
  );
};

const CoachingContent = ({ coaching, mode, probLabel, prob }) => {
  if (!coaching) return <div className="p-4 text-text-secondary text-sm text-center">Envía tu primer mensaje para recibir coaching</div>;
  return (
    <div className="p-4 space-y-4">
      {coaching.alerta && (
        <div className="flex items-start gap-2 bg-red-500/10 border border-red-500/30 rounded-xl p-3">
          <AlertTriangle size={14} className="text-red-400 mt-0.5 flex-shrink-0" />
          <span className="text-red-400 text-xs">{coaching.alerta}</span>
        </div>
      )}

      <div>
        <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">Etapa S.E.T.</span>
        <div className="mt-1">
          <span className={`text-sm font-bold px-3 py-1 rounded-full ${
            coaching.etapa_set === 'S' ? 'bg-blue-500/20 text-blue-400' :
            coaching.etapa_set === 'E' ? 'bg-amber-500/20 text-amber-400' :
            coaching.etapa_set === 'T' ? 'bg-green-500/20 text-green-400' :
            'bg-red-500/20 text-red-400'
          }`}>
            {coaching.etapa_set === 'S' ? 'S — Situación' :
             coaching.etapa_set === 'E' ? 'E — Emoción' :
             coaching.etapa_set === 'T' ? 'T — Transición' :
             'Fuera de etapa'}
          </span>
        </div>
      </div>

      {coaching.que_hizo_bien && (
        <div>
          <span className="text-xs font-semibold text-green-400 uppercase tracking-wider">✅ Bien</span>
          <p className="text-text-primary text-sm mt-1">{coaching.que_hizo_bien}</p>
        </div>
      )}

      {coaching.que_mejorar && (
        <div>
          <span className="text-xs font-semibold text-amber-400 uppercase tracking-wider">⚡ Mejorar</span>
          <p className="text-text-primary text-sm mt-1">{coaching.que_mejorar}</p>
        </div>
      )}

      {coaching.mensaje_alternativo && (
        <div>
          <span className="text-xs font-semibold text-accent-coral uppercase tracking-wider">💡 Alternativa sugerida</span>
          <div className="mt-2 bg-bg-input rounded-xl p-3 text-text-primary text-sm leading-relaxed">
            {coaching.mensaje_alternativo}
          </div>
          <CopyButton text={coaching.mensaje_alternativo} />
        </div>
      )}

      {coaching.recurso_sugerido && (
        <div>
          <span className="text-xs font-semibold text-purple-400 uppercase tracking-wider">📚 Recurso a entregar</span>
          <p className="text-text-primary text-sm mt-1">{coaching.recurso_sugerido}</p>
        </div>
      )}

      <div className="space-y-3 pt-2">
        <FomoBar value={coaching.nivel_fomo} label={mode === PRIMER_CONTACTO ? 'Urgencia del prospecto' : 'FOMO generado'} />
        {prob !== undefined && (
          <FomoBar value={prob} label={probLabel} />
        )}
      </div>
    </div>
  );
};

// Tarjeta de coaching EN EL FLUJO del chat, justo debajo del mensaje del
// setter que la generó. Antes el único lugar donde vivía el feedback era el
// panel lateral (desktop) o un drawer inferior que había que abrir a mano
// (mobile) — en conversaciones largas, el autoscroll lleva la vista al fondo
// del chat para mostrar la respuesta del prospecto, pero en mobile el drawer
// se abre como overlay fijo cubriendo justo esa misma zona inferior de la
// pantalla (bottom-24, hasta 60vh), compitiendo por el mismo espacio que el
// mensaje recién scrolleado — el alumno termina cerrando el drawer para leer
// al prospecto, y sin drawer abierto siente que "dejó de evaluar". Poner la
// tarjeta dentro del propio flujo de mensajes hace que el mismo
// scrollIntoView que ya trae la respuesta del prospecto a la vista traiga
// también el coaching, sin overlay que compita por pantalla.
const InlineCoachingCard = ({ coaching, mode }) => {
  if (!coaching) return null;
  const { label: probLabel, value: prob } = getProbInfo(mode, coaching);
  return (
    <div className="flex justify-start animate-fade-in">
      <div className="w-full max-w-xs overflow-hidden rounded-2xl border border-accent-coral/30 bg-bg-card md:max-w-sm lg:max-w-md">
        <div className="flex items-center justify-between gap-2 px-4 pt-3.5">
          <span className="text-[10px] font-black uppercase tracking-wider text-accent-coral">Coaching de este mensaje</span>
          <ScoreBadge score={coaching.puntuacion_mensaje} />
        </div>
        <CoachingContent coaching={coaching} mode={mode} probLabel={probLabel} prob={prob} />
      </div>
    </div>
  );
};

const Simulator = () => {
  const { user, refreshUser } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { mode, config } = location.state || {};
  const chatEndRef = useRef(null);
  const inputRef = useRef(null);

  const [project, setProject] = useState(null);
  const [prospectProfile, setProspectProfile] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [lastCoaching, setLastCoaching] = useState(null);
  const [coachingVisible, setCoachingVisible] = useState(false);
  const [leadState, setLeadState] = useState('abierto');
  // Primer contacto: estado de control de la conversación (evasivas,
  // insistencias, lo revelado, desenlace) y si todavía falta la respuesta del
  // prospecto en el turno en curso (el coaching puede llegar después).
  const [control, setControl] = useState(null);
  const [awaitingProspect, setAwaitingProspect] = useState(false);
  const [scores, setScores] = useState([]);
  const [lastFomo, setLastFomo] = useState(0);
  const [sessionId] = useState(crypto.randomUUID());
  const [ended, setEnded] = useState(false);
  // Datos del cierre ya detectado, en espera de navegar al reporte — separar
  // esto de `ended` (que solo controla qué UI se muestra) permite mostrar el
  // aviso de cierre YA, sin todavía desmontar el chat.
  const [pendingClose, setPendingClose] = useState(null);

  useEffect(() => {
    if (!mode || !config) { navigate('/simulate'); return; }
    let active = true;
    getProjectById(config.projectId).then(({ project: proj }) => {
      if (!active) return;
      if (!proj) { navigate('/simulate'); return; }
      setProject(proj);
      initSession(proj);
    });
    return () => { active = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const initSession = async (proj) => {
    setLoading(true);
    try {
      const profile = await generateProspectProfile(proj, mode, config);
      setProspectProfile(profile);
      // Primer contacto: el prospecto escribe primero con un mensaje breve
      // («Info», «Precio»…) tomado del perfil y validado en el navegador; no
      // hace falta una llamada extra a la IA para la apertura.
      if (mode === PRIMER_CONTACTO) {
        const opening = pickOpeningMessage(profile.apertura_inicial, config.temperatura);
        setMessages([{ id: crypto.randomUUID(), role: 'prospect', content: opening.text, time: formatTime() }]);
        setLeadState('abierto');
        setControl(createControlState({ ...profile, ...config }));
        setLoading(false);
        return;
      }
      const fullProfile = { ...profile, ...config };
      const systemPrompt = buildSystemPrompt(mode, proj, fullProfile);
      // Apertura: consigna explícita por modalidad (antes "START_SIMULATION",
      // que el modelo a veces tomaba como una orden fuera de la ficción). Si la
      // IA no logra una apertura válida tras su reintento, se usa una apertura
      // neutra de respaldo para que la sesión pueda empezar igual.
      const initMessages = [{ role: 'user', content: buildLegacyOpeningRequest(mode, proj, fullProfile) }];
      let response;
      try {
        response = await callClaude(systemPrompt, initMessages, CHAT_MODEL_OPTIONS);
      } catch (openingError) {
        if (!(openingError instanceof AiResponseError && openingError.kind === 'character')) throw openingError;
        response = LEGACY_FALLBACK_OPENINGS[mode] || LEGACY_FALLBACK_OPENINGS.outbound;
      }
      const prospectMsg = {
        id: crypto.randomUUID(),
        role: 'prospect',
        content: response.respuesta_prospecto,
        time: formatTime(),
      };
      setMessages([prospectMsg]);
      setLeadState(response.estado_lead);
    } catch (err) {
      console.error(err);
      setMessages([{
        id: crypto.randomUUID(),
        role: 'system',
        // AiRequestError ya trae un mensaje para el alumno (sesión, acceso, límite).
        content: err instanceof AiRequestError ? err.message : `Error iniciando simulación: ${err.message}. Inténtalo de nuevo.`,
        time: formatTime(),
      }]);
    }
    setLoading(false);
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // El cierre real (navigate a /simulation-report, que desmonta este chat
  // entero) se dispara desde acá, no desde dentro de sendMessage — separar
  // "detectar el cierre" de "ejecutar el cierre" le da al chat un respiro
  // real (2.2s) mostrando el aviso de "Simulación completada" ANTES de
  // desmontar, en vez de encadenar setEnded(true) + navigate() casi en el
  // mismo tick. Ese desmontaje inmediato, justo cuando React también estaba
  // re-renderizando por el setEnded, era terreno fértil para el
  // "NotFoundError: removeChild" si algo externo (ej. Google Translate)
  // había tocado el DOM del chat un instante antes — ver también el fix de
  // translate="no" en index.html, que ataca la causa raíz de esa mutación
  // externa. El cleanup del timeout evita llamar a endSession si el usuario
  // ya navegó fuera por su cuenta (botón "Terminar") antes de que corriera.
  useEffect(() => {
    if (!pendingClose) return undefined;
    const timer = setTimeout(() => {
      endSession(pendingClose.finalState, pendingClose.finalMessages);
    }, 2200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingClose]);

  // Conversación enviada al modelo (Outbound, Inbound y Reactivación): empieza
  // con la misma consigna de apertura, así el modelo ve siempre una
  // conversación coherente (ver utils/legacyCharacter.js).
  const buildAPIMessages = (currentMessages, newSetterMessage) => buildLegacyHistory({
    mode, project, profile: { ...prospectProfile, ...config }, messages: currentMessages, newSetterMessage,
  });

  // Primer contacto: el prospecto se muestra apenas llega y el coaching se
  // agrega a ese mismo turno cuando termina. Mientras tanto no se puede enviar
  // otro mensaje ni terminar (las puntuaciones quedan en orden) y, si el turno
  // cerró la conversación, el cierre espera al coaching para que el reporte y
  // el guardado incluyan la última puntuación.
  const sendPrimerContactoTurn = async (text, updatedMessages) => {
    setAwaitingProspect(true);
    const { prospect, coach } = startPrimerContactoTurn({
      call: primerContactoCall, project, profile: { ...prospectProfile, ...config }, history: messages, setterText: text, control,
    });
    const response = await prospect;
    const prospectMsg = {
      id: crypto.randomUUID(),
      role: 'prospect',
      content: response.respuesta_prospecto,
      time: formatTime(),
      coaching: null,
      coachingPending: true,
    };
    setMessages(prev => [...prev, prospectMsg]);
    setLeadState(response.estado_lead);
    setControl(response.control);
    setAwaitingProspect(false);
    const terminal = isTerminalState(mode, response.estado_lead);
    if (terminal) setEnded(true);

    const coachResult = await coach;
    const { coaching } = coachResult;
    // El coaching trae las citas que confirman situación y motivo, y la
    // característica inventada que haya verificado: quedan en el control para
    // los turnos siguientes y para decidir si la cita es válida.
    const controlAfterCoach = applyCoachResult(response.control, coachResult);
    setControl(controlAfterCoach);
    // La urgencia del prospecto la calcula el código con las frases verificadas
    // (se muestra como nivel_fomo, «Urgencia del prospecto»).
    const coachingShown = coachingWithUrgency(coaching, controlAfterCoach);
    const finalProspectMsg = { ...prospectMsg, coaching: coachingShown, coachingPending: false };
    setMessages(prev => prev.map(m => (m.id === prospectMsg.id ? finalProspectMsg : m)));
    if (coachingShown) setLastCoaching(coachingShown);
    // Solo se suman puntuaciones válidas (1–10): un turno sin puntuación
    // válida no cuenta, en vez de entrar como 0.
    if (validateScore(coaching?.puntuacion_mensaje) !== null) setScores(prev => [...prev, coaching.puntuacion_mensaje]);
    setLastFomo(urgencyOf(controlAfterCoach).valor);
    // Una cita conseguida con información inventada que el alumno nunca
    // corrigió se guarda como cita_no_valida: queda lo que pasó, pero no
    // cuenta como éxito (ver primerContactoFinalState).
    if (terminal) setPendingClose({ finalState: primerContactoFinalState(response.estado_lead, controlAfterCoach), finalMessages: [...updatedMessages, finalProspectMsg] });
  };

  const sendMessage = async () => {
    if (!input.trim() || sending || ended) return;
    const text = input.trim();
    setInput('');
    setSending(true);

    const setterMsg = {
      id: crypto.randomUUID(),
      role: 'setter',
      content: text,
      time: formatTime(),
    };
    const updatedMessages = [...messages, setterMsg];
    setMessages(updatedMessages);

    try {
      // Primer contacto: prospecto y coaching en llamadas separadas (el
      // coaching no ve el perfil privado ni la respuesta nueva), con control
      // de estados y respuesta progresiva. Las demás modalidades siguen con su
      // única llamada de doble rol.
      if (mode === PRIMER_CONTACTO) {
        await sendPrimerContactoTurn(text, updatedMessages);
        setSending(false);
        setTimeout(() => inputRef.current?.focus(), 100);
        return;
      }
      const response = await callClaude(buildSystemPrompt(mode, project, { ...prospectProfile, ...config }), buildAPIMessages(messages, text), CHAT_MODEL_OPTIONS);

      const prospectMsg = {
        id: crypto.randomUUID(),
        role: 'prospect',
        content: response.respuesta_prospecto,
        time: formatTime(),
        coaching: response.coaching,
      };
      setMessages(prev => [...prev, prospectMsg]);
      if (response.coaching) setLastCoaching(response.coaching);
      setLeadState(response.estado_lead);
      setScores(prev => [...prev, response.coaching?.puntuacion_mensaje || 0]);
      setLastFomo(response.coaching?.nivel_fomo || 0);
      // Ya NO se auto-abre el drawer mobile: el coaching de este turno queda
      // visible inline en el propio flujo del chat (InlineCoachingCard). El
      // drawer se deja para consulta opcional bajo demanda (FOMO, probabilidad,
      // recurso sugerido) — abrirlo automáticamente lo ponía como overlay fijo
      // justo sobre la zona donde el autoscroll acababa de traer la respuesta
      // del prospecto, obligando a elegir entre ver el coaching o el chat.

      // Check if simulation ended naturally — se muestra el aviso de cierre
      // de inmediato (ver bloque "ended" más abajo); el efecto de arriba
      // (pendingClose) se encarga de navegar al reporte con un pequeño
      // margen después.
      // Los estados que cierran la sesión dependen de la modalidad.
      if (isTerminalState(mode, response.estado_lead)) {
        setEnded(true);
        setPendingClose({ finalState: response.estado_lead, finalMessages: [...updatedMessages, prospectMsg] });
      }
    } catch (err) {
      // Si el servidor rechazó la solicitud (sesión, acceso o límite), el
      // mensaje del setter no llegó a evaluarse: se quita del chat y vuelve al
      // campo de texto para reenviarlo sin perder la conversación. En Primer
      // contacto, un corte de red que persiste tras el reintento se trata igual.
      const network = mode === PRIMER_CONTACTO && isNetworkError(err);
      // Respuesta fuera de personaje descartada: el mensaje del setter vuelve
      // al campo de texto para reenviarlo (no queda sin respuesta en el chat).
      const discarded = err instanceof AiResponseError && err.kind === 'character';
      const rejected = err instanceof AiRequestError || network || discarded;
      if (rejected) setInput(text);
      setAwaitingProspect(false);
      setMessages(prev => [...(rejected ? prev.filter(m => m.id !== setterMsg.id) : prev), {
        id: crypto.randomUUID(),
        role: 'system',
        content: network ? NETWORK_ERROR_MESSAGE : rejected ? err.message : `Error: ${err.message}`,
        time: formatTime(),
      }]);
    }
    setSending(false);
    setTimeout(() => inputRef.current?.focus(), 100);
  };

  const endSession = (finalState, finalMessages) => {
    setEnded(true);
    const session = {
      id: sessionId,
      userId: user.id,
      projectId: config.projectId,
      projectName: project?.name,
      mode,
      scores,
      finalState: finalState || leadState,
      finalFomo: lastFomo,
      // Primer contacto: estado de la urgencia verificado en los turnos (lo
      // que mostraba la barra); el informe solo le agrega la última respuesta
      // del prospecto, que ningún coaching vio (o lo usa tal cual si falla).
      urgency: mode === PRIMER_CONTACTO ? (control?.urgencia || null) : null,
      urgencyControl: mode === PRIMER_CONTACTO ? { invenciones: control?.invenciones || [] } : null,
      messages: finalMessages || messages,
      prospectProfile,
      createdAt: new Date().toISOString(),
    };
    // Persistencia en Supabase (fuente de verdad del SET Score para Opportunity Hub
    // y para el gate de SET Score de Misiones Diarias). No se espera esta llamada
    // para no retrasar la navegación al reporte. El insert dispara un trigger que
    // recalcula profiles.set_score en la base de datos — pero el objeto `user` en
    // memoria (AuthContext) no se entera solo, así que se refresca explícitamente
    // encadenado al mismo guardado (sin bloquear tampoco), para que Dashboard,
    // Sidebar y el resto ya vean el SET Score correcto sin necesitar un refresh
    // completo de la página.
    saveSimulatorSession({
      userId: user.id,
      projectId: config.projectId,
      projectName: project?.name,
      mode,
      scores,
      finalState: finalState || leadState,
    }).then(() => refreshUser());
    navigate('/simulation-report', { state: { session } });
  };

  const modeColor = getModeColor(mode);

  if (loading) {
    return (
      <div className="min-h-screen bg-bg-primary flex items-center justify-center flex-col gap-4">
        <Loader2 size={32} className="text-accent-coral animate-spin" />
        <div className="text-text-secondary text-sm">Generando perfil del prospecto...</div>
      </div>
    );
  }

  return (
    <div key={sessionId} className="flex min-h-screen bg-bg-primary">
      {/* Chat area */}
      <div className="flex-1 flex flex-col max-w-2xl mx-auto w-full">
        {/* Header */}
        <div className="sticky top-0 z-30 bg-bg-card border-b border-border-subtle px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full flex items-center justify-center text-lg flex-shrink-0" style={{ backgroundColor: modeColor + '20' }}>
              {prospectProfile?.nombre?.[0] || '?'}
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-text-primary text-sm truncate">{prospectProfile?.nombre || 'Prospecto'}</div>
              {/* En Primer contacto el perfil es privado: solo nombre y canal. */}
              <div className="text-text-secondary text-xs truncate">{mode === PRIMER_CONTACTO ? config?.canal : prospectProfile?.tipNegocio}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <ModeBadge mode={mode} size="sm" />
            <button
              onClick={() => endSession()}
              disabled={mode === PRIMER_CONTACTO && sending}
              className="flex items-center gap-1 text-text-secondary hover:text-red-400 text-xs border border-border-subtle rounded-lg px-3 py-2 transition-colors disabled:opacity-40"
            >
              <Flag size={12} />
              Terminar
            </button>
          </div>
        </div>

        {/* Lead state indicator */}
        <div className="px-4 py-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-subtle bg-bg-primary/50">
          <span className="text-xs text-text-secondary">Estado del lead:</span>
          <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
            ['pidio_llamada', 'confirmado_con_entusiasmo', 'quiere_reagendar'].includes(leadState)
              ? 'bg-green-500/20 text-green-400'
              : ['cerrado', 'cancelo'].includes(leadState)
              ? 'bg-red-500/20 text-red-400'
              : leadState === 'no_califica'
              ? 'bg-slate-500/20 text-slate-300'
              : leadState === 'resistente'
              ? 'bg-orange-500/20 text-orange-400'
              : 'bg-blue-500/20 text-blue-400'
          }`}>
            {mode === PRIMER_CONTACTO && control?.desenlace === 'cita_condicionada'
              ? OUTCOME_LABELS.cita_condicionada.toLowerCase()
              : leadState?.replace('_', ' ')}
          </span>
          {scores.length > 0 && (
            <span className="text-xs text-text-secondary ml-auto">
              Promedio: {Math.round(scores.reduce((a, b) => a + b, 0) / scores.length * 10) / 10}/10
            </span>
          )}
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 pb-36 md:pb-24">
          {messages.map((msg, index) => {
            // La coaching de un turno llega junto con la respuesta del
            // prospecto (mismo objeto response), pero visualmente pertenece
            // al mensaje del setter que la generó — se ancla mirando un paso
            // adelante en el array, no al propio msg.
            const nextMsg = messages[index + 1];
            const turnCoaching = msg.role === 'setter' && nextMsg?.role === 'prospect' ? nextMsg.coaching : null;
            return (
              <Fragment key={msg.id}>
                <div
                  className={`flex ${msg.role === 'setter' ? 'justify-end' : msg.role === 'system' ? 'justify-center' : 'justify-start'} animate-fade-in`}
                >
                  {msg.role === 'system' ? (
                    <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-xs px-4 py-2 rounded-xl max-w-sm text-center break-words">
                      {msg.content}
                    </div>
                  ) : (
                    <div className={`max-w-xs md:max-w-sm lg:max-w-md ${msg.role === 'setter' ? 'items-end' : 'items-start'} flex flex-col`}>
                      <div className={`px-4 py-2.5 text-sm leading-relaxed break-words ${msg.role === 'setter' ? 'bubble-sent text-white' : 'bubble-received text-text-primary'}`}>
                        {msg.content}
                      </div>
                      <div className="flex items-center gap-1 mt-1 px-1">
                        <span className="text-text-secondary text-xs">{msg.time}</span>
                        {msg.role === 'setter' && <span className="text-blue-400 text-xs">✓✓</span>}
                      </div>
                    </div>
                  )}
                </div>
                {turnCoaching && <InlineCoachingCard coaching={turnCoaching} mode={mode} />}
                {msg.role === 'setter' && nextMsg?.coachingPending && (
                  <div className="text-text-secondary text-xs px-1 animate-pulse">Analizando tu mensaje…</div>
                )}
              </Fragment>
            );
          })}
          {sending && (mode !== PRIMER_CONTACTO || awaitingProspect) && (
            <div className="flex justify-start animate-fade-in">
              <div className="bubble-received px-4 py-3 flex gap-1">
                <span className="w-2 h-2 bg-text-secondary rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                <span className="w-2 h-2 bg-text-secondary rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                <span className="w-2 h-2 bg-text-secondary rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Input */}
        {!ended && (
          <div className="fixed bottom-0 left-0 right-0 md:relative md:bottom-auto bg-bg-card border-t border-border-subtle px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]" style={{ zIndex: 35 }}>
            <div className="max-w-2xl mx-auto flex items-end gap-3">
              <textarea
                ref={inputRef}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
                }}
                placeholder="Escribe tu mensaje al prospecto..."
                rows={1}
                className="flex-1 bg-bg-input border border-border-subtle rounded-2xl px-4 py-3 text-text-primary placeholder-text-secondary text-base md:text-sm resize-none focus:border-accent-coral transition-colors max-h-32 overflow-y-auto"
                style={{ minHeight: '44px' }}
              />
              <button
                onClick={sendMessage}
                disabled={!input.trim() || sending}
                className="flex-shrink-0 w-11 h-11 flex items-center justify-center rounded-full bg-accent-coral text-white disabled:opacity-40 hover:bg-accent-coral/90 transition-all"
              >
                <Send size={18} />
              </button>
            </div>
          </div>
        )}
        {ended && (
          <div className="fixed bottom-0 left-0 right-0 md:relative bg-bg-card border-t border-border-subtle px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-center" style={{ zIndex: 35 }}>
            <p className="flex items-center justify-center gap-2 text-sm font-bold text-green-400">
              <Check size={16} /> {mode === PRIMER_CONTACTO && control ? `Conversación terminada: ${OUTCOME_LABELS[control.desenlace].toLowerCase()}` : '¡Simulación completada con éxito!'}
            </p>
            <p className="mt-1 text-text-secondary text-xs">Preparando tu reporte de desempeño...</p>
          </div>
        )}
      </div>

      {/* Coaching Panel desktop */}
      <div className="hidden md:block w-80 flex-shrink-0 p-4">
        <CoachingPanel coaching={lastCoaching} mode={mode} visible={true} onToggle={() => {}} />
      </div>

      {/* Coaching toggle mobile */}
      {lastCoaching && (
        <button
          onClick={() => setCoachingVisible(!coachingVisible)}
          className="fixed bottom-28 right-4 md:hidden z-50 bg-accent-coral text-white rounded-full w-12 h-12 flex items-center justify-center shadow-lg"
        >
          {coachingVisible ? <X size={18} /> : <ChevronUp size={18} />}
        </button>
      )}

      {/* Mobile coaching drawer */}
      <div className="md:hidden">
        <CoachingPanel coaching={lastCoaching} mode={mode} visible={coachingVisible} onToggle={() => setCoachingVisible(!coachingVisible)} />
      </div>
    </div>
  );
};

export default Simulator;
