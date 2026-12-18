import { useRoute, useToasts } from './hooks';
import { LibrariesScreen, LibraryScreen } from './screens/Libraries';
import { ShelfScreen } from './screens/Shelf';
import { ReviewScreen } from './screens/Review';
import { SearchScreen } from './screens/Search';
import { BookDetailScreen } from './screens/BookDetail';
import { SettingsScreen } from './screens/Settings';

export function App() {
  const route = useRoute();
  const toasts = useToasts();
  const [page, id] = route;
  let body;
  switch (page) {
    case 'library': body = <LibraryScreen id={id} />; break;
    case 'shelf': body = <ShelfScreen id={id} />; break;
    case 'photo': body = <ReviewScreen photoId={id} />; break;
    case 'search': body = <SearchScreen initial={id ?? ''} />; break;
    case 'book': body = <BookDetailScreen id={id} />; break;
    case 'settings': body = <SettingsScreen />; break;
    default: body = <LibrariesScreen />;
  }
  const tab = page === 'search' || page === 'book' ? 'search' : page === 'settings' ? 'settings' : 'home';
  return (
    <>
      <header class="topbar">
        <a href="#/" class="brand"><img src="./icon.svg" alt="" width={28} height={28} /> ShelfSnap</a>
      </header>
      <main class="content">{body}</main>
      <nav class="tabbar" aria-label="Hlavní navigace">
        <a href="#/" class={tab === 'home' ? 'on' : ''}><span>📚</span>Knihovny</a>
        <a href="#/search" class={tab === 'search' ? 'on' : ''}><span>🔎</span>Hledat</a>
        <a href="#/settings" class={tab === 'settings' ? 'on' : ''}><span>⚙️</span>Nastavení</a>
      </nav>
      <div class="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} class={`toast ${t.kind}`}>{t.text}</div>)}
      </div>
    </>
  );
}
