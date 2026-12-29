/**
 * RH Piscinas — app Android.
 * O app é uma "casca" nativa que abre o site do sistema (WebView):
 *  - atualiza sozinho: mudou o site, mudou o app;
 *  - sessão/login guardados como no navegador;
 *  - câmera e galeria para as fotos das visitas, com a permissão pedida só na hora de usar;
 *  - microfone para o áudio do chat e localização para achar a cidade ou mandar o ponto da piscina, só quando a pessoa toca no botão;
 *  - avisos na hora, com o app fechado, e envio em segundo plano das limpezas guardadas sem internet (Android);
 *  - assinatura pela Google Play, com PIX como segunda opção (Android);
 *  - só HTTPS e só o endereço do sistema: o resto abre fora do app;
 *  - relatório em PDF direto no compartilhar do Android (WhatsApp, e-mail, Drive…);
 *  - botão voltar do Android fecha janelas, volta telas e só então sai;
 *  - WhatsApp, ligação, mapa e links externos abrem no app certo;
 *  - tela própria quando fica sem internet.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, BackHandler, Image, Linking, NativeModules, PermissionsAndroid, Platform,
  Pressable, StatusBar, StyleSheet, Text, ToastAndroid, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView as RNWebView, WebViewMessageEvent, WebViewNavigation } from 'react-native-webview';

// A tipagem do WebView ainda não acompanha o React 19; o componente funciona normalmente.
const WebView = RNWebView as unknown as React.ComponentType<any>;
type WebHandle = { injectJavaScript: (js: string) => void; reload: () => void };
import { COLORS, SITE_URL } from './src/config';

const SITE = new URL(SITE_URL);

/** Chamadas do site para o app: câmera, avisos e assinatura. Entra antes da página carregar. */
const CALLS = `
(function () {
  if (window.__rhpCall) return;
  document.documentElement && document.documentElement.classList.add('in-app');
  var wait = {}, seq = 0;
  window.__rhpCall = function (fn, args) {
    return new Promise(function (resolve, reject) {
      var id = ++seq; wait[id] = { ok: resolve, no: reject };
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'call', id: id, fn: fn, args: args || {} }));
    });
  };
  window.__rhpReply = function (id, ok, value) {
    var w = wait[id]; if (!w) return; delete wait[id];
    if (ok) w.ok(value); else w.no(new Error(value || 'Não foi possível concluir. Tente de novo.'));
  };
})();
true;
`;

/** Ponte com o site: o app avisa que está no app e repassa cor da barra e o botão voltar. */
const BRIDGE = `
(function () {
  if (window.__rhpApp) return; window.__rhpApp = true;
  document.documentElement.classList.add('in-app');
  var post = function (m) { try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {} };
  var lastColor = '';
  function sendColor() {
    var top = document.querySelector('.topbar');
    var hex = function (c) { var m = String(c).match(/\\d+(\\.\\d+)?/g); if (!m || m.length < 3 || (m[3] !== undefined && +m[3] < 0.5)) return ''; return '#' + m.slice(0, 3).map(function (v) { return ('0' + (+v).toString(16)).slice(-2); }).join(''); };
    var lum = function (h) { var n = parseInt(h.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000; };
    var color = '';
    if (document.querySelector('.login, .boot-fail') || document.documentElement.classList.contains('ar-intro-on')) color = '${COLORS.dark}';
    else if (top) color = hex(getComputedStyle(top).backgroundColor) || hex(getComputedStyle(document.body).backgroundColor);
    else color = hex(getComputedStyle(document.body).backgroundColor);
    color = color || '${COLORS.dark}';
    var dark = lum(color) < 140;
    if (color !== lastColor) { lastColor = color; post({ type: 'theme', color: color, dark: dark }); }
  }
  new MutationObserver(sendColor).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  sendColor();
  // PDF pronto no site → compartilhar do Android
  var pend = {}, seq = 0;
  if (${Platform.OS === 'android'}) window.__rhpShareFile = function (file) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var end = function (ok) { if (!pend[id]) return; clearTimeout(pend[id].t); delete pend[id]; if (ok) resolve(); else reject(new Error('share')); };
      pend[id] = { end: end, t: setTimeout(function () { end(false); }, 20000) };
      var rd = new FileReader();
      rd.onerror = function () { end(false); };
      rd.onload = function () { post({ type: 'pdf', id: id, name: file.name, data: String(rd.result).split(',')[1] || '' }); };
      rd.readAsDataURL(file);
    });
  };
  window.__rhpShareDone = function (id, ok) { if (pend[id]) pend[id].end(ok); };
  // botão voltar do Android
  window.__rhpBack = function () {
    var lb = document.querySelector('.lightbox');
    if (lb) { lb.click(); return; }
    var closes = document.querySelectorAll('.sheet [data-close], [data-close]');
    if (closes.length) { closes[closes.length - 1].click(); return; }
    var first = document.querySelector('.tabbar [data-route]');
    var cur = (location.hash || '').slice(1).split('?')[0];
    if (first && cur && cur !== first.getAttribute('data-route')) { location.hash = first.getAttribute('data-route'); return; }
    if (!first && history.length > 1 && cur) { history.back(); return; }
    post({ type: 'exit' });
  };
})();
true;
`;

function isOwnPage(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host === SITE.host && u.pathname.startsWith(SITE.pathname.replace(/\/$/, '') || '/');
  } catch {
    return false;
  }
}

/** Privacidade, termos e exclusão de conta abrem no navegador, para a pessoa voltar ao app sem se perder. */
const isLegalPage = (url: string) => /[?&]a=public\.legal_open\b/.test(url) || /\/legal\//.test(url);

/** Só estes tipos de link podem sair do app. */
const OUTSIDE = /^(https?|tel|mailto|whatsapp|geo|waze|google\.navigation|maps):/i;

type CallArgs = { ask?: boolean; produtos?: string[]; produto?: string; ref?: string; pix?: boolean; abrir?: boolean; chave?: string; feita?: number; foto?: string; campos?: Record<string, string> };

/** O que o site pode pedir ao app. Qualquer outro nome é recusado. */
async function answerCall(fn: string, args: CallArgs): Promise<unknown> {
  const { RhpCobranca, RhpAvisos } = NativeModules;
  if (fn === 'camera') {
    if (Platform.OS !== 'android') return true;
    const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA, {
      title: 'Foto da piscina', message: 'A câmera é usada só para tirar a foto que o cliente recebe quando a limpeza termina.',
      buttonPositive: 'Continuar', buttonNegative: 'Agora não',
    });
    return r === PermissionsAndroid.RESULTS.GRANTED;
  }
  if (fn === 'microphone') {
    if (Platform.OS !== 'android') return { granted: true }; // no iPhone, o próprio sistema pergunta
    const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
      title: 'Áudio na conversa', message: 'O microfone é usado só enquanto você grava um áudio no chat.',
      buttonPositive: 'Continuar', buttonNegative: 'Agora não',
    });
    return { granted: r === PermissionsAndroid.RESULTS.GRANTED };
  }
  if (fn === 'location') {
    if (Platform.OS !== 'android') return { granted: true };
    const { ACCESS_FINE_LOCATION: fine, ACCESS_COARSE_LOCATION: coarse } = PermissionsAndroid.PERMISSIONS;
    // o Android 12 em diante exige pedir as duas juntas; a página só consegue ler o ponto com a exata
    const r = await PermissionsAndroid.requestMultiple([fine, coarse]);
    return { granted: r[fine] === PermissionsAndroid.RESULTS.GRANTED };
  }
  if (fn === 'notifications') {
    if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return { granted: true };
    const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (await PermissionsAndroid.check(perm)) return { granted: true };
    return { granted: args.ask ? (await PermissionsAndroid.request(perm)) === PermissionsAndroid.RESULTS.GRANTED : false };
  }
  if (RhpAvisos && fn === 'avisos') return RhpAvisos.checar();
  if (RhpAvisos && fn === 'bateria') return { limitado: await RhpAvisos.bateria(args.abrir === true) };
  if (RhpAvisos && fn === 'fila_guardar') return RhpAvisos.guardar(String(args.chave || ''), Number(args.feita) || Date.now(), JSON.stringify(args.campos || {}), String(args.foto || ''));
  if (RhpAvisos && fn === 'fila_apagar') return RhpAvisos.apagar(String(args.chave || ''));
  if (!RhpCobranca) throw new Error('A assinatura pelo app não está disponível neste aparelho.');
  if (fn === 'prices') return RhpCobranca.prices((args.produtos || []).map(String));
  if (fn === 'purchases') return RhpCobranca.purchases();
  if (fn === 'buy') return RhpCobranca.buy(String(args.produto || ''), String(args.ref || ''), args.pix === true);
  throw new Error('Função desconhecida.');
}

async function openOutside(url: string) {
  if (!OUTSIDE.test(url)) return;
  try {
    await Linking.openURL(url);
  } catch {
    // whatsapp:// sem o WhatsApp instalado → tenta pelo navegador
    const m = url.match(/^whatsapp:\/\/send\?(.*)$/);
    if (m) Linking.openURL('https://api.whatsapp.com/send?' + m[1]).catch(() => {});
    else if (Platform.OS === 'ios') Alert.alert('Não foi possível abrir este link.');
    else ToastAndroid.show('Não foi possível abrir este link.', ToastAndroid.SHORT);
  }
}

export default function App() {
  const web = useRef<WebHandle>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [bar, setBar] = useState({ color: COLORS.dark, dark: true });
  const exitArmed = useRef(0);

  // botão voltar: o site decide (fecha janela / volta tela); na tela inicial, toque duas vezes para sair
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (offline) return false;
      web.current?.injectJavaScript('window.__rhpBack && window.__rhpBack(); true;');
      return true;
    });
    return () => sub.remove();
  }, [offline]);

  const onMessage = useCallback((e: WebViewMessageEvent) => {
    if (!isOwnPage(e.nativeEvent.url)) return;
    let msg: { type?: string; color?: string; dark?: boolean; id?: number; name?: string; data?: string; fn?: string; args?: CallArgs };
    try { msg = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (msg.type === 'theme' && msg.color) setBar({ color: msg.color, dark: !!msg.dark });
    if (msg.type === 'pdf' && msg.data) {
      const id = Number(msg.id) || 0;
      const done = (ok: boolean) => web.current?.injectJavaScript(`window.__rhpShareDone && window.__rhpShareDone(${id}, ${ok}); true;`);
      Promise.resolve()
        .then(() => NativeModules.RhpCompartilhar.pdf(String(msg.name || 'relatorio.pdf'), msg.data))
        .then(() => done(true), () => done(false));
    }
    if (msg.type === 'call' && msg.fn) {
      const id = Number(msg.id) || 0;
      const reply = (ok: boolean, value: unknown) =>
        web.current?.injectJavaScript(`window.__rhpReply && window.__rhpReply(${id}, ${ok}, ${JSON.stringify(value ?? null).replace(/</g, '\\u003c')}); true;`);
      answerCall(msg.fn, msg.args || {}).then((v) => reply(true, v), (err: Error) => reply(false, err?.message));
    }
    if (msg.type === 'exit') {
      const now = Date.now();
      if (now - exitArmed.current < 2000) BackHandler.exitApp();
      else { exitArmed.current = now; ToastAndroid.show('Toque de novo para sair', ToastAndroid.SHORT); }
    }
  }, []);

  // links: páginas do sistema ficam no app; WhatsApp, telefone, mapas e outros sites abrem fora
  const onShouldStart = useCallback((req: WebViewNavigation) => {
    const { url } = req;
    if (url === 'about:blank' || url.startsWith('blob:')) return true;
    if (isOwnPage(url) && !isLegalPage(url)) return true;
    openOutside(url);
    return false;
  }, []);

  const retry = () => { setOffline(false); setLoading(true); web.current?.reload(); };

  return (
    <SafeAreaProvider>
      <StatusBar barStyle={bar.dark ? 'light-content' : 'dark-content'} />
      <SafeAreaView style={[styles.fill, { backgroundColor: bar.color }]} edges={['top', 'bottom']}>
        {offline ? (
          <View style={styles.offline}>
            <Image source={require('./src/logo.png')} style={styles.logo} />
            <Text style={styles.title}>Sem conexão</Text>
            <Text style={styles.text}>Não foi possível falar com o servidor. Confira a internet e tente de novo.</Text>
            <Pressable style={({ pressed }) => [styles.btn, pressed && { opacity: 0.85 }]} onPress={retry} android_ripple={{ color: '#ffffff33' }}>
              <Text style={styles.btnText}>Tentar de novo</Text>
            </Pressable>
          </View>
        ) : (
          <WebView
            ref={web}
            source={{ uri: SITE_URL }}
            style={styles.fill}
            originWhitelist={['*']} // quem decide é o onShouldStart: só o sistema, só em HTTPS
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            thirdPartyCookiesEnabled={false}
            mixedContentMode="never"
            cacheEnabled
            cacheMode="LOAD_DEFAULT"
            allowFileAccess={false}
            allowsInlineMediaPlayback
            allowsBackForwardNavigationGestures // iPhone não tem botão voltar: arrastar da borda volta a tela
            geolocationEnabled
            mediaCapturePermissionGrantType="grant"
            setSupportMultipleWindows={false}
            overScrollMode="never"
            textZoom={100}
            pullToRefreshEnabled
            applicationNameForUserAgent={Platform.OS === 'ios' ? 'RHPiscinasAppIOS/1.5 RHPiscinasApp/1.5' : 'RHPiscinasApp/1.5'}
            injectedJavaScriptBeforeContentLoaded={CALLS}
            injectedJavaScript={CALLS + BRIDGE}
            onMessage={onMessage}
            onShouldStartLoadWithRequest={onShouldStart}
            onLoadEnd={() => setLoading(false)}
            onError={() => { setLoading(false); setOffline(true); }}
            onHttpError={(e: { nativeEvent: { statusCode: number; url: string } }) => { if (e.nativeEvent.statusCode >= 500 && e.nativeEvent.url === SITE_URL) setOffline(true); }}
            onRenderProcessGone={() => web.current?.reload()}
          />
        )}
        {loading && !offline ? (
          <View style={styles.splash} pointerEvents="none">
            <Image source={require('./src/logo.png')} style={styles.logo} />
            <ActivityIndicator color={COLORS.red} size="large" style={styles.spinner} />
          </View>
        ) : null}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  splash: { ...StyleSheet.absoluteFill, backgroundColor: COLORS.dark, alignItems: 'center', justifyContent: 'center' },
  spinner: { marginTop: 24 },
  logo: { width: 96, height: 96, borderRadius: 24, backgroundColor: '#fff' },
  offline: { flex: 1, backgroundColor: COLORS.dark, alignItems: 'center', justifyContent: 'center', padding: 28 },
  title: { color: COLORS.cream, fontSize: 24, fontWeight: '800', marginTop: 20 },
  text: { color: COLORS.muted, fontSize: 15, textAlign: 'center', marginTop: 8, maxWidth: 320, lineHeight: 21 },
  btn: { marginTop: 24, backgroundColor: COLORS.red, borderRadius: 14, height: 52, paddingHorizontal: 32, alignItems: 'center', justifyContent: 'center', minWidth: 240 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '800' },
});
