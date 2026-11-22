import React, { createContext, useContext, useState, useEffect } from 'react';
import { AppState, Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { eu, editarPerfil, salvarPreferencias, avisarOnline, avisarOffline, tempoReal } from '../api';
import { sessao } from '../api/sessao';
import { CORES as CORES_LIGHT, CORES_DARK, Tema } from '../constants/theme';
import { reiniciarApp } from '../utils/reiniciarApp';
import { executarTransicaoTema } from '../components/TransicaoTema';


type Cores = Tema;

interface AppSettingsContextType {
  // Aparência
  modoEscuro: boolean;
  tamanhoFonte: string;
  setModoEscuro: (v: boolean) => void;
  setTamanhoFonte: (v: string) => void;

  // Notificações
  notifGeral: boolean;
  notifAvisos: boolean;
  notifEventos: boolean;
  notifMatch: boolean;
  notifMensagens: boolean;
  notifDiario: boolean;
  somNotif: string;
  vibracao: boolean;
  setNotifGeral: (v: boolean) => void;
  setNotifAvisos: (v: boolean) => void;
  setNotifEventos: (v: boolean) => void;
  setNotifMatch: (v: boolean) => void;
  setNotifMensagens: (v: boolean) => void;
  setNotifDiario: (v: boolean) => void;
  setSomNotif: (v: string) => void;
  setVibracao: (v: boolean) => void;

  // Privacidade
  visibilidade: string;
  statusOnline: boolean;
  serieFiltro: string;
  setVisibilidade: (v: string) => void;
  setStatusOnline: (v: boolean) => void;
  setSerieFiltro: (v: string) => void;

  // Helpers (calculados)
  cores: Cores;
  fonteScale: number;
  carregando: boolean;

  // Sincronizar com Firebase quando login muda
  recarregarDoFirebase: (uid: string) => Promise<void>;
}

const AppSettingsContext = createContext<AppSettingsContextType | undefined>(undefined);


export const AppSettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // ── States ──
  const [modoEscuro, setModoEscuroState] = useState(false);
  const [tamanhoFonte, setTamanhoFonteState] = useState('Normal');
  const [notifGeral, setNotifGeralState] = useState(true);
  const [notifAvisos, setNotifAvisosState] = useState(true);
  const [notifEventos, setNotifEventosState] = useState(true);
  const [notifMatch, setNotifMatchState] = useState(true);
  const [notifMensagens, setNotifMensagensState] = useState(true);
  const [notifDiario, setNotifDiarioState] = useState(true);
  const [somNotif, setSomNotifState] = useState('Normal');
  const [vibracao, setVibracaoState] = useState(true);
  const [visibilidade, setVisibilidadeState] = useState('Público');
  const [statusOnline, setStatusOnlineState] = useState(true);
  const [serieFiltro, setSerieFiltroState] = useState('Não definir');
  const [carregando, setCarregando] = useState(true);

  // ── Calculados ──
  const cores = modoEscuro ? CORES_DARK : CORES_LIGHT;
  const fonteScale =
    tamanhoFonte === 'Pequeno' ? 0.9 :
    tamanhoFonte === 'Grande'  ? 1.15 : 1;

  // ── Carregar do AsyncStorage no boot ──
  useEffect(() => {
    carregarLocal();
  }, []);

  // ── Online/Offline via AppState (backup global, complementa o NotificacaoProvider) ──
  useEffect(() => {
    const handler = AppState.addEventListener('change', (nextState) => {
      if (!sessao.acesso()) return;
      if (nextState === 'active') avisarOnline().catch(() => {});
      else avisarOffline().catch(() => {});
    });
    return () => handler.remove();
  }, []);

  // Ao entrar (o tempo real conecta), puxa privacidade do servidor e envia as preferências deste aparelho
  useEffect(() => tempoReal.ouvir(ev => {
    if (ev.tipo !== 'pronto') return;
    recarregarDoServidor();
    AsyncStorage.multiGet(['cfg_notifGeral', 'cfg_notifAvisos', 'cfg_notifEventos', 'cfg_notifMatch', 'cfg_notifMensagens', 'cfg_notifDiario'])
      .then(pares => {
        const m: Record<string, string | null> = Object.fromEntries(pares);
        sincronizarPrefsNotif({
          geral: m.cfg_notifGeral !== '0', avisos: m.cfg_notifAvisos !== '0', eventos: m.cfg_notifEventos !== '0',
          match: m.cfg_notifMatch !== '0', mensagens: m.cfg_notifMensagens !== '0', diario: m.cfg_notifDiario !== '0',
        });
      }).catch(() => {});
  }), []);

  const carregarLocal = async () => {
    try {
      const configs = await AsyncStorage.multiGet([
        'cfg_modoEscuro', 'cfg_tamanhoFonte', 'cfg_notifGeral',
        'cfg_notifAvisos', 'cfg_notifEventos', 'cfg_notifMatch', 'cfg_notifMensagens', 'cfg_notifDiario',
        'cfg_somNotif', 'cfg_vibracao', 'cfg_serieFiltro',
      ]);
      const map: Record<string, string | null> = {};
      configs.forEach(([k, v]) => map[k] = v);

      if (map.cfg_modoEscuro    !== null) setModoEscuroState(map.cfg_modoEscuro === '1');
      if (map.cfg_tamanhoFonte  !== null) setTamanhoFonteState(map.cfg_tamanhoFonte || 'Normal');
      if (map.cfg_notifGeral    !== null) setNotifGeralState(map.cfg_notifGeral !== '0');
      if (map.cfg_notifAvisos   !== null) setNotifAvisosState(map.cfg_notifAvisos !== '0');
      if (map.cfg_notifEventos  !== null) setNotifEventosState(map.cfg_notifEventos !== '0');
      if (map.cfg_notifMatch    !== null) setNotifMatchState(map.cfg_notifMatch !== '0');
      if (map.cfg_notifMensagens !== null) setNotifMensagensState(map.cfg_notifMensagens !== '0');
      if (map.cfg_notifDiario   !== null) setNotifDiarioState(map.cfg_notifDiario !== '0');
      if (map.cfg_somNotif      !== null) setSomNotifState(map.cfg_somNotif || 'Normal');
      if (map.cfg_vibracao      !== null) setVibracaoState(map.cfg_vibracao !== '0');
      if (map.cfg_serieFiltro   !== null) setSerieFiltroState(map.cfg_serieFiltro || 'Não definir');

      // Já logado (sessão restaurada): puxa do servidor
      if (sessao.acesso()) recarregarDoServidor();
    } catch (e) {
      console.error('Erro carregar configs:', e);
    } finally {
      setCarregando(false);
    }
  };

  const recarregarDoServidor = async () => {
    try {
      const u = await eu();
      setVisibilidadeState(u.visibilidade || 'Público');
      setStatusOnlineState(u.mostrarStatusOnline !== false);
    } catch (e) {
      console.log('Erro ao carregar configurações do servidor:', e);
    }
  };

  // O servidor usa estas preferências para decidir se manda cada push
  const sincronizarPrefsNotif = (prefs: Record<string, boolean>) => {
    if (sessao.acesso()) salvarPreferencias(prefs).catch(() => {});
  };
  const salvarPrefNotif = async (campo: string, valor: boolean) => {
    if (sessao.acesso()) salvarPreferencias({ [campo]: valor }).catch(() => {});
  };

  // ── Helpers de salvar ──
  const salvarLocal = async (chave: string, valor: any) => {
    try {
      await AsyncStorage.setItem(
        chave,
        typeof valor === 'boolean' ? (valor ? '1' : '0') : String(valor)
      );
    } catch (e) { console.error(e); }
  };

  const salvarFirestore = async (campo: string, valor: any) => {
    try {
      if (campo === 'visibilidade') await editarPerfil({ visibilidade: valor });
      else if (campo === 'statusOnline') await editarPerfil({ mostrarStatusOnline: valor });
    } catch (e) { console.error(e); }
  };

  // ── Setters públicos (atualizam state + persistem) ──
  // A paleta é aplicada antes das telas carregarem (index.ts), então trocar
  // o tema exige recarregar o JS.
  const setModoEscuro = async (v: boolean) => {
    // a onda cobre a tela e só então o app reinicia por baixo dela
    if (!(await executarTransicaoTema(v))) return;
    setModoEscuroState(v);
    await salvarLocal('cfg_modoEscuro', v);
    reiniciarApp();
  };
  const setTamanhoFonte = (v: string) => {
    setTamanhoFonteState(v);
    salvarLocal('cfg_tamanhoFonte', v);
  };
  const setNotifGeral = (v: boolean) => {
    setNotifGeralState(v);
    salvarLocal('cfg_notifGeral', v);
    salvarPrefNotif('geral', v);
  };
  const setNotifAvisos = (v: boolean) => {
    setNotifAvisosState(v);
    salvarLocal('cfg_notifAvisos', v);
    salvarPrefNotif('avisos', v);
  };
  const setNotifEventos = (v: boolean) => {
    setNotifEventosState(v);
    salvarLocal('cfg_notifEventos', v);
    salvarPrefNotif('eventos', v);
  };
  const setNotifMatch = (v: boolean) => {
    setNotifMatchState(v);
    salvarLocal('cfg_notifMatch', v);
    salvarPrefNotif('match', v);
  };
  const setNotifDiario = (v: boolean) => {
    setNotifDiarioState(v);
    salvarLocal('cfg_notifDiario', v);
    salvarPrefNotif('diario', v);
  };
  const setNotifMensagens = (v: boolean) => {
    setNotifMensagensState(v);
    salvarLocal('cfg_notifMensagens', v);
    salvarPrefNotif('mensagens', v);
  };
  const setSomNotif = (v: string) => {
    setSomNotifState(v);
    salvarLocal('cfg_somNotif', v);
  };
  const setVibracao = (v: boolean) => {
    setVibracaoState(v);
    salvarLocal('cfg_vibracao', v);
  };
  const setVisibilidade = (v: string) => {
    setVisibilidadeState(v);
    salvarFirestore('visibilidade', v);
  };
  const setStatusOnline = (v: boolean) => {
    setStatusOnlineState(v);
    salvarFirestore('statusOnline', v);
  };
  const setSerieFiltro = (v: string) => {
    setSerieFiltroState(v);
    salvarLocal('cfg_serieFiltro', v);
  };

  const value: AppSettingsContextType = {
    modoEscuro, tamanhoFonte,
    setModoEscuro, setTamanhoFonte,
    notifGeral, notifAvisos, notifEventos, notifMatch, notifMensagens, notifDiario, somNotif, vibracao,
    setNotifGeral, setNotifAvisos, setNotifEventos, setNotifMatch, setNotifMensagens, setNotifDiario, setSomNotif, setVibracao,
    visibilidade, statusOnline, serieFiltro,
    setVisibilidade, setStatusOnline, setSerieFiltro,
    cores, fonteScale, carregando,
    recarregarDoFirebase: (_uid: string) => recarregarDoServidor(),   // nome antigo, mantido
  };

  return (
    <AppSettingsContext.Provider value={value}>
      {children}
    </AppSettingsContext.Provider>
  );
};


export const useAppSettings = () => {
  const ctx = useContext(AppSettingsContext);
  if (!ctx) {
    throw new Error('useAppSettings precisa estar dentro de <AppSettingsProvider>');
  }
  return ctx;
};
