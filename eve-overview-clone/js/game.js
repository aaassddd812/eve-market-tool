// ===== 端游 / 手游 =====
// 右上角「切换服务器」里除了端游的宁静 / 晨曦 / 曙光，还有手游的国际服（EVE Echoes）和国服（星战前夜：无烬星河）。
// 选了手游，整个网站换成手游模式：只留手游用得上的页面（市场目录看物品资料、装配），其余菜单隐藏，数据换成手游的（echoes-data.json）。
// 记在 localStorage：eve-game（pc / echoes）、eve-echoes-server（intl / cn）；端游的服务器（eve-server，js/server.js）不动，切回端游还是原来那个服。
// 切换后整页刷新，各模块加载时读一次即可。index-v2.html 开头也读 eve-game，给 <html> 加 data-game="echoes"，样式里按它隐藏端游才有的东西。
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

export const ECHOES = read('eve-game') === 'echoes';
export const ECHOES_SERVER = read('eve-echoes-server') === 'cn' ? 'cn' : 'intl';
export const ECHOES_SERVERS = [
  { id: 'intl', name: '国际服', full: 'EVE Echoes', sub: '手游 · 国际服' },
  { id: 'cn', name: '国服', full: '星战前夜：无烬星河', sub: '手游 · 国服（暂用国际服数据）' }
];
// 手游模式下留着的页面
export const ECHOES_VIEWS = new Set(['market', 'fit']);
// 手游物品 ID 是 11 位数（100 亿以上），端游物品 ID 都在 1 亿以下：链接里的物品属于哪个游戏可以直接看出来
export const isEchoesId = (id) => Number(id) >= 1e10;

// game：'pc' | 'echoes'；server：端游服务器 id（tq / serenity / infinity）或手游服务器 id（intl / cn）
export function switchGame(game, server) {
  try {
    localStorage.setItem('eve-game', game);
    if (server) localStorage.setItem(game === 'echoes' ? 'eve-echoes-server' : 'eve-server', server);
  } catch { /* 隐私模式下记不住，仍按这次的选择刷新 */ }
  location.reload();
}
