// The icons of `icon`: a closed set of everyday names. Their drawings are in the app's `ui/icon-data.ts`.
export const ICON_NAMES = [
  'arrow', 'bell', 'book', 'box', 'calendar', 'cart', 'chart', 'chat', 'check', 'clock', 'close', 'code',
  'download', 'edit', 'eye', 'file', 'filter', 'fire', 'flag', 'heart', 'help', 'home', 'inbox', 'info',
  'link', 'list', 'lock', 'mail', 'menu', 'money', 'phone', 'pin', 'play', 'plus', 'refresh', 'search',
  'send', 'settings', 'share', 'star', 'tag', 'ticket', 'tool', 'trash', 'truck', 'user', 'users', 'warning',
  'wave', 'thermometer', 'sun', 'moon', 'cloud', 'rain', 'drop', 'wind', 'leaf', 'bolt', 'camera', 'image',
  'video', 'music', 'mic', 'bookmark', 'upload', 'logout', 'key', 'shield', 'map', 'compass', 'globe', 'anchor',
  'car', 'plane', 'coffee', 'food', 'gift', 'bag', 'card', 'wallet', 'briefcase', 'building', 'clipboard', 'folder',
  'grid', 'trophy', 'award', 'target', 'activity', 'minus', 'basket', 'brush', 'sail',
] as const;

/** Names of other icon sets, which are only ever suggested against. */
const SYNONYMS: Record<string, (typeof ICON_NAMES)[number]> = {
  waves: 'wave', water: 'drop', droplet: 'drop', lightning: 'bolt', zap: 'bolt', photo: 'image', picture: 'image', utensils: 'food', restaurant: 'food', medal: 'award', temperature: 'thermometer', weather: 'sun', magnifier: 'search', magnify: 'search', find: 'search', lookup: 'search', delete: 'trash', bin: 'trash', remove: 'trash', gear: 'settings', cog: 'settings',
  pencil: 'edit', cross: 'close', x: 'close', cancel: 'close', notification: 'bell', notifications: 'bell', alarm: 'bell', email: 'mail', envelope: 'mail',
  package: 'box', parcel: 'box', location: 'pin', marker: 'pin', person: 'user', profile: 'user', account: 'user', people: 'users', team: 'users', group: 'users',
  flame: 'fire', message: 'chat', comment: 'chat', comments: 'chat', wrench: 'tool', add: 'plus', new: 'plus', tick: 'check', done: 'check', house: 'home',
  cash: 'money', dollar: 'money', pound: 'money', payment: 'money', graph: 'chart', stats: 'chart', alert: 'warning', error: 'warning', question: 'help',
  document: 'file', page: 'file', hamburger: 'menu', delivery: 'truck', van: 'truck', password: 'lock', view: 'eye', reload: 'refresh', external: 'link',
  time: 'clock', date: 'calendar', favorite: 'heart', like: 'heart', label: 'tag', next: 'arrow', forward: 'arrow',
};

export const synonymOf = (name: string): string | undefined => (Object.hasOwn(SYNONYMS, name.toLowerCase()) ? SYNONYMS[name.toLowerCase()] : undefined);
