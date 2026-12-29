> Türkçe çeviri. Esas metin [İngilizce README](../../README.md) dosyasıdır; bu sürüm `8dcf63f` commit'inden (29 Aralık 2026, UTC) çevrildi ve yeni bir kullanıcının ihtiyaç duyduğu ilk bölümleri kapsar.

# AgentHaven

**Her sağlayıcının yapay zekâ kodlama ajanlarını tek bir yerel panoda başlatın, birlikte uyum içinde çalıştırın ve işlerini gözden geçirin.**
**Claude Code, Codex, Gemini CLI, OpenCode, Copilot, Cursor ve betikleriniz aynı projede, birbirinin işini ezmeden çalışır.**

AgentHaven, insanların ve her sağlayıcıdan yapay zekâ ajanlarının bir proje üzerinde birlikte çalıştığı yerel bir iş panosudur: Claude, Codex, Gemini, Copilot, Cursor, Windsurf, yerel modeller, betikler ve eğitim işleri. Ne yapılması gerektiğini, kimin ne üzerinde çalıştığını, her görevin neyi beklediğini, neye mal olduğunu ve sıradaki ajanın hangi bağlama ihtiyaç duyduğunu gösterir. Kuralları pano uygular; bu yüzden hiçbir ajanın kurallara kendiliğinden uyacağına güvenmek gerekmez.

> ⭐ **AgentHaven işinize yarıyorsa yıldız vermeyi düşünün.** Ücretsiz ve açık kaynaklıdır; her yıldız, birden fazla ajan çalıştıran başka kişilerin de onu bulmasına yardımcı olur.

## Hızlı başlangıç

Node.js 20 veya üzeri ile:

```sh
npx -y agenthaven@latest serve
```

<http://127.0.0.1:4777> adresinden kontrol panelini açın, bir hedef belirleyin ve birkaç görev ekleyin. Ardından bir ajan bağlayın.

**Claude Code: eklentiyi kurun** (MCP araçları, eğik çizgi komutları ve hook'lar tek adımda). Claude Code içinde:

```text
/plugin install agenthaven --marketplace laaielichter/agenthaven
```

2.1.275'ten eski Claude Code sürümlerinde önce `/plugin marketplace add laaielichter/AgentHaven`, sonra `/plugin install agenthaven@agenthaven` komutunu kullanın. Ardından `/agenthaven:next` yazın. Ayrıntılar için [Claude Code eklentisi](../../README.md#the-claude-code-plugin) bölümüne bakın.

**Diğer tüm MCP istemcileri** (Codex, Gemini CLI, Cursor, VS Code, Zed, …) aynı eklentiyi `npx` ile çalıştırır:

```sh
npx -y agenthaven@latest mcp --agent codex
```

Sonra ajana şunu söyleyin: *"AgentHaven panosundaki sıradaki görevi al."* Bilgisayarınızdaki bütün ajan uygulamalarını tek seferde de bağlayabilirsiniz:

```sh
npx -y agenthaven@latest connect
```

Uygulama mı tercih edersiniz? [Masaüstü uygulaması](#kurulum) ajan uygulamalarınızı kendiliğinden bağlar.
Elle yapılandırma için [MCP istemcisi kurulum kılavuzuna](../guides/clients.md) (İngilizce) bakın.

## Neden AgentHaven?

| Birden fazla ajan aynı projeyi paylaştığında çıkan sorun | AgentHaven ne yapar? |
|---|---|
| İki ajan aynı dosyaları düzenler ve birbirinin değişikliklerini ezer | **Dosya sahiplenme**: her görev kendi dosyalarını listeler; görev etkin olduğu sürece başka hiç kimse onunla çakışan bir işi üstlenemez. Claude Code'da düzenlemeyi eklentinin kendisi reddeder |
| Bir ajan çöker veya oturumu sona erer, görevi sonsuza kadar "devam ediyor" durumunda kalır | **Süreli sahiplenme**: 30 dakika boyunca yaşam belirtisi gelmezse sahiplenme sona erer ve görev bir notla panoya döner |
| Ajanlar rastgele iş seçer veya temel işler bitmeden başlar | **`next_task`**: bir ajanın şu anda başlayabileceği en önemli görevi verir (öncelik, tamamlanmış bağımlılıklar, boşta olan dosyalar, uyan beceriler) |
| Bir ajan iş bitmediği hâlde "bitti" der veya kendi işini onaylar | **Kabul ölçütlerinin** tamamı işaretlenmelidir; *inceleme* gerektiren görevler ise başka birinin onayını ister |
| Uzun bir işin ne kadar ilerlediğini veya neye mal olduğunu kimse görmez | Görev başına **ilerleme, kullanım ve metrikler** (token, maliyet, kayıp, doğruluk, geçen testler) grafiklerle gösterilir; **bütçe** aşıldığında görev engellenir |
| Sıradaki ajan sıfırdan başlar | Özet ve sonraki adımları içeren **devirler**, görev yorumları ve ortak proje belleği |
| Aynı hatalar her yeni ajanla geri gelir | **Dreaming**: oturumlar arasında bir dreaming ajanı neyin ters gittiğini okur ve bunu sıradaki ajana ulaşan derslere dönüştürür |
| Ajanlar sormak yerine tahmin eder, bulgularını kendine saklar veya birbirini görmezden gelir | Yanıtlanana kadar soranın görevini duraklatan **sorular**, **mesajlar** ve `@mentions`, ayrıca her ajan için bir **gelen kutusu** |
| İş ajanlar arasında gidip gelir veya sonsuz bir inceleme döngüsüne girer | **Yetkiliye aktarma**: süresi dolan 3 sahiplenme, reddedilen 3 inceleme veya geri dönen 3 devirden sonra görev lidere ya da bir insana gider |
| Ajanlar kontrol etmeden "doğrulandı" der veya incelemeyi kimse üstlenmez | Göndermek için **doğrulama** zorunludur; **inceleyen** otomatik seçilir (`review` becerisi), istenirse iki inceleyen şartı konabilir |
| Bir görev tek oturum için fazla büyüktür | **Alt görevler** (`split_task`), istenirse sıralı; üst görev ancak hepsi bitince kapanır |
| Sıradaki ajan ipin ucunu kaçırır | **`get_context`**: hedef, üst görev, bağımlılıkların teslim ettikleri, açık sorular, yorumlar, ilgili notlar, yakındaki sahiplenmeler ve kimin yardım edebileceği |
| Ajanlar iş bittikten sonra da çalışmayı sürdürür | Tamamlanma tanımı olan bir **hedef**; her şey bittiğinde pano bunu bildirir |
| Karar verecek bir insan yoktur | **Yalnızca ajan modu** ve bir insanın haklarına sahip bir **lider** ajan; hiçbir insan katılmadıysa kendiliğinden açılır |
| Bir ajan ortak belleğe zehirli talimatlar veya sızmış bir anahtar yazar ve bunu bütün ajanlar okur | **Guard**: hiçbir şey saklanmadan önce gizli bilgiler çıkarılır, görünmez karakterler temizlenir ve talimat gibi görünen notlar bir insan serbest bırakana kadar karantinada tutulur |
| Paralel çalışan ajanlar git'te çakışır ve görevlerinin dışındaki dosyaları düzenler | **Görev başına worktree**, gerçek değişiklikleri sahiplenilen dosyalarla karşılaştıran bir **kapsam denetimi** ve etkin dallar arasında bir **çakışma radarı** |
| Beş ajan beş dalı bitirir ama kimse bunları birleştirmez veya tek başına geçen iki dal birlikte hedef dalı bozar | **Birleştirme kuyruğu**: biten her dal geçici bir worktree'de birleştirilir, denetimler birleşmiş sonuç üzerinde çalışır, başarısız bir yığın onu bozan görev bulunana kadar ikiye bölünerek incelenir, yalnızca yeşil iş hedefe ulaşır ve hata, ajanına görev olarak geri döner. Bir **öngörü**, çakışmaları ve birleştirme sırasını önceden bildirir |
| Testler çalıştırılmadan "testler geçiyor" denir veya testler geçene kadar gevşetilir | **Doğrulanmış denetimler**: AgentHaven insanın yapılandırdığı denetimleri kendisi çalıştırır ve her commit için bir kayıt tutar; onay için denetimlerin geçmesi, değiştirilen testler için de bir insan gerekir |
| Bir ajan bir klasörü yeniden düzenlemek üzeredir ama bunun için henüz bir görev yoktur | **Dosya rezervasyonları**: dosyalar, klasörler veya glob kalıpları 1 ila 480 dakika boyunca ayrılır; git'teki **pre-commit koruması**, başka bir ajanın elindeki dosyalara dokunan commit'i reddeder |
| Ajanı artık ortada olmayan, engellenmiş veya incelemedeki bir görev dosyalarını sonsuza kadar tutar | **Sahipsiz kalan işleri kurtarma**: 72 saat sonra (ayarlanabilir) dosyalar serbest bırakılır, görev gerekçesini ve yazarını korur, lidere veya bir insana haber verilir |
| Yüzlerce görev içeren bir pano, ajanın bağlamını doldurur | **Sayfalı listeler ve hazır görev kuyruğu**: `list_tasks` 50 kısa satırla yanıt verir ve diğer her görevin neden başlayamadığını söyler; `brief` ajanın son oturumundan bu yana değişenleri özetler; `search_tasks` gerisini bulur |
| Yinelenen bir çağrı aynı yorumu veya maliyeti iki kez yazar | **Idempotency anahtarları**: aynı `requestId` (veya `Idempotency-Key` başlığı) ile yinelenen bir yazma isteği ilk yanıtı alır ve hiçbir şeyi değiştirmez |
| Her sağlayıcının kendi araçları vardır | **Dört katılım yolu**: MCP eklentisi, her ajanın düzenleyebileceği ortak bir `WORKBOARD.md`, betikler için yerel bir HTTP API veya hiç kurulum gerektirmeden [AgentHaven tarafından başlatılma](../../README.md#let-agenthaven-start-the-agents); `agenthaven task ...` aynı işi herhangi bir terminalden yapar |

## Kurulum

**Masaüstü uygulaması:** `.exe` (Windows) veya `.dmg` (macOS) dosyasını [Releases](https://github.com/laaielichter/AgentHaven/releases) sayfasından ya da en son CI çalışmasının çıktılarından indirin.
İmzasız derlemelerde: Windows'ta *More info → Run anyway* (Ek bilgi → Yine de çalıştır) seçin; macOS'te uygulamaya sağ tıklayıp *Open* (Aç) seçin.

**Ajanlar kendiliğinden bağlanır.** Masaüstü uygulaması açılırken bilgisayarınızdaki ajan uygulamalarını (Claude Desktop, Claude Code, Cursor, Copilot'lu VS Code, Windsurf, Gemini CLI, Codex, LM Studio ve Zed) bulur ve AgentHaven'ı MCP ayarlarına ekler. Hangilerinin bağlandığını bir bildirim şeridi gösterir; bu uygulamaları bir kez yeniden başlatın. Sonradan kurduğunuz ajan uygulamaları 10 dakika içinde bağlanır; AgentHaven'ın eski bir kopyasını gösteren bağlantılar da (uygulamayı taşıdıktan veya güncelledikten sonra) onarılır. Diğer bütün ayarlar korunur, yorum içeren dosyalar da okunur ve bir `.agenthaven-backup` kopyası oluşturulur. [Eklentisi](../../README.md#the-claude-code-plugin) kurulu olan Claude Code'a dokunulmaz; böylece araçları iki kez görünmez.

Kontrol panelinin üst kısmındaki **Connect agents** düğmesi her uygulamayı ve durumunu *Connect*, *Reconnect* ve *Disconnect* seçenekleriyle gösterir; otomatik bağlantıyı kapatan bir anahtar da vardır. Bağlantısını kestiğiniz bir uygulama bağlantısız kalır. Terminalden: `agenthaven connect` (kurulu bütün uygulamalar), `agenthaven connect cursor codex`, `agenthaven connect --list`, `agenthaven connect --off cursor`. JetBrains ve diğer MCP istemcileri için *Agents → Copy MCP Config* seçeneğini kullanın.

**Uygulama olmadan (Node.js 20+)**, bu deponun bir klonundan (veya `node bin/agenthaven.js` yerine `npx -y agenthaven@latest` yazarak):

```sh
node bin/agenthaven.js --version             # AgentHaven sürümünü yazdırır
node bin/agenthaven.js serve                 # kontrol paneli: http://127.0.0.1:4777
node bin/agenthaven.js status                # kısa özet: hedef, sayılar, kim ne üzerinde çalışıyor, hangi işler bir insanı bekliyor
node bin/agenthaven.js task ready --agent me # şu anda başlayabileceğiniz görevler (İngilizce README'de "Working from the terminal" bölümüne bakın)
node bin/agenthaven.js doctor                # çalışma alanını ve kurulumu denetler; her bulgu nasıl düzeltileceğini söyler
node bin/agenthaven.js config --agent claude # ajanınız için MCP yapılandırma parçası
node bin/agenthaven.js mcp --agent claude    # eklentinin kendisi (stdio)
node bin/agenthaven.js config --http --agent codex # URL kabul eden ajanlar için aynı araçlar, URL üzerinden
```

Gerisi için [İngilizce README](../../README.md) dosyasına bakın: [ajanları AgentHaven ile başlatmak](../../README.md#let-agenthaven-start-the-agents), [ajanların katılması için dört yol](../../README.md#four-ways-for-agents-to-join) ve [terminalden çalışmak](../../README.md#working-from-the-terminal).
