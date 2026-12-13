-- StruvaMap — Supabase şema taslağı
-- Not: web'de auth yok (anonim session_id). Mobil (Android) gerçek auth
-- kullanıyor (bkz. profiles); results.user_id auth'lu kayıtlarda dolu,
-- web'in anonim kayıtlarında null kalır — iki akış aynı tabloyu paylaşır.
-- Backend (NestJS) service-role key ile yazar; RLS anonim client'tan doğrudan
-- yazmayı engeller.

create table if not exists results (
  id uuid primary key default gen_random_uuid(),
  test_id text not null,
  session_id text not null,
  -- Web'in anonim kayıtlarında hep null; mobilde hesap silinince de null'a
  -- döner (bkz. auth.controller.ts deleteAccount) — sonuç kişisel veri
  -- taşımadan (session_id zaten rastgele bir cihaz kimliği) korunur.
  user_id uuid references auth.users (id),
  answers jsonb not null,
  score jsonb not null,       -- ScoreResult (rsi, dimensions, indices, ...)
  created_at timestamptz not null default now()
);

create index if not exists results_user_id_idx on results (user_id);

create index if not exists results_session_id_idx on results (session_id);
create index if not exists results_test_id_idx on results (test_id);

create table if not exists comparisons (
  id uuid primary key default gen_random_uuid(),
  test_id text not null,
  result_id_a uuid not null references results (id),
  result_id_b uuid not null references results (id),
  created_at timestamptz not null default now()
);

-- Ürün ölçümü: huninin nerede koptuğunu görmek için olay kaydı.
-- Kişisel veri tutulmaz (IP, user-agent, kimlik yok); yalnızca anonim
-- session_id ve olay adı. Sonuçlarla aynı gizlilik çizgisinde.
create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  session_id text not null,
  test_id text,
  props jsonb,
  created_at timestamptz not null default now()
);

create index if not exists events_name_idx on events (name);
create index if not exists events_created_at_idx on events (created_at);
create index if not exists events_session_id_idx on events (session_id);

-- Quiz içeriği: eskiden @struva/shared içinde koda gömülüydü, artık admin
-- panelinden düzenlenebilsin diye DB'de. definition = TestDefinition (bkz.
-- packages/shared/src/types.ts) birebir JSON'u.
create table if not exists tests (
  id text primary key,
  definition jsonb not null,
  updated_at timestamptz not null default now()
);

-- Mobil kullanıcı adı+şifre girişi: Supabase Auth e-posta ister, bu yüzden
-- backend username'den sentetik bir e-posta üretir (bkz. auth/username.util.ts)
-- ve gerçek kullanıcı adını burada tutar. auth.users silinirse profil de gider.
create table if not exists profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null,
  -- E-posta doğrulaması yok; şifremi unuttum akışı bunun yerine opsiyonel bu
  -- soru/cevaba dayanıyor (cevap hash'li, bkz. auth/security-answer.util.ts).
  security_question text,
  security_answer_hash text,
  created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_lower_idx on profiles (lower(username));

-- Mobil push bildirimi: davet edenin cihaz FCM token'ı, kendi sonucuna
-- (result_id) bağlı tutulur. Karşı taraf testi bitirip kıyaslama oluşunca
-- backend bu token'a push atar (bkz. comparisons.service.ts). Sonuç silinirse
-- token da gitsin diye cascade.
create table if not exists push_tokens (
  result_id uuid primary key references results (id) on delete cascade,
  fcm_token text not null,
  created_at timestamptz not null default now()
);

-- Kalıcı eş/partner eşleştirmesi. comparisons'tan farkı: tek seferlik değil,
-- iki auth.users kaydını sürekli birbirine bağlar. Mobil-only (auth şart),
-- bu yüzden result_id değil doğrudan user_id kullanılıyor.
create table if not exists pulse_pairs (
  id uuid primary key default gen_random_uuid(),
  test_id text not null,
  user_id_a uuid not null references auth.users (id) on delete cascade,
  user_id_b uuid references auth.users (id) on delete cascade,
  invite_code text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);

create unique index if not exists pulse_pairs_invite_code_idx on pulse_pairs (invite_code);
create index if not exists pulse_pairs_user_a_idx on pulse_pairs (user_id_a);
create index if not exists pulse_pairs_user_b_idx on pulse_pairs (user_id_b);

-- Unpair: satırı silmek yerine status='ended' yapılır (bkz. PairsService.end).
-- pulse_checkins olduğu gibi kalır — getActivePair() zaten
-- yalnızca status='active' aradığı için ended eşleşme her iki tarafın
-- ekranından da otomatik kaybolur. Kalıcı silme (30 gün sonra) ayrı bir
-- temizlik job'ı işi, MVP kapsamı dışında.
alter table pulse_pairs add column if not exists ended_at timestamptz;
alter table pulse_pairs add column if not exists ended_by uuid references auth.users (id) on delete set null;

-- Bir çift için günde tek satır: o günün sorusu + iki tarafın cevabı.
-- Ayrı bir "answers" tablosu yerine tek satırda a/b kolonları — çift zaten
-- yalnızca iki kişi, join gerekmiyor.
create table if not exists pulse_checkins (
  id uuid primary key default gen_random_uuid(),
  pair_id uuid not null references pulse_pairs (id) on delete cascade,
  checkin_date date not null,
  question_key text not null,
  answer_a smallint,
  answer_b smallint,
  answered_a_at timestamptz,
  answered_b_at timestamptz,
  morning_push_sent_at timestamptz,
  evening_notified_a_at timestamptz,
  evening_notified_b_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists pulse_checkins_pair_date_idx on pulse_checkins (pair_id, checkin_date);
create index if not exists pulse_checkins_date_idx on pulse_checkins (checkin_date);

-- Kalıcı, kullanıcı bazlı push token deposu. push_tokens (result_id bazlı,
-- tek kullanımlık) tablosu bozulmuyor, bu ayrı bir sorumluluk.
create table if not exists user_push_tokens (
  user_id uuid primary key references auth.users (id) on delete cascade,
  fcm_token text not null,
  updated_at timestamptz not null default now()
);

-- Web'de çözülen bir sonucu mobil app'e (formsuz, anonim ya da gerçek
-- kimliğe) taşımak için kısa ömürlü, tek kullanımlık kod. session_id'nin
-- kendisi değil, ayrı üretilmiş rastgele bir token — session_id zaten
-- localStorage'da taşınabilir bir değer, claim gibi tek seferlik bir yetki
-- için ayrı bir sır olması gerekiyor.
create table if not exists claim_tokens (
  token text primary key,
  result_id uuid not null references results (id) on delete cascade,
  expires_at timestamptz not null,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists claim_tokens_result_id_idx on claim_tokens (result_id);

-- Tahmin modu: davet eden kişi, karşı taraf testi bitirmeden önce onun her
-- boyuttaki skorunu tahmin eder (bkz. packages/shared/src/prediction.ts).
-- Sonuç başına tek tahmin; kıyaslama oluşunca API artık değiştirmeye izin
-- vermez (bkz. apps/api/src/predictions/predictions.service.ts).
create table if not exists predictions (
  result_id uuid primary key references results (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  dimensions jsonb not null, -- { [boyutId]: 0-100 }
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Kişisel ilişki haritası: kullanıcının adlandırdığı ilişkiler ("Ayşe",
-- "Yöneticim"). Her ilişki tek test türüne bağlı; sonuçlar isteğe bağlı
-- olarak bir ilişkiye bağlanır (web anonim akışı etkilenmez, alan boş kalır).
create table if not exists relationships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  test_id text not null,
  label text not null,
  created_at timestamptz not null default now()
);

create index if not exists relationships_user_idx on relationships (user_id);

alter table results add column if not exists relationship_id uuid references relationships (id) on delete set null;

-- İlişkiye bağlı nabız eşleşmesi: ilişki detayında nabız özeti test
-- sonuçlarının yanında gösterilir. Her kullanıcı kendi
-- ilişkisini bağlar (eşleşme iki kişi arasında ortak, ilişki kişiye özel).
alter table relationships add column if not exists pulse_pair_id uuid references pulse_pairs (id) on delete set null;

-- Arşivlenen (artık aktif olmayan) ilişkiler Harita'da ve örüntülerde
-- gösterilmez; geçmişleri ve notları korunur.
alter table relationships add column if not exists archived_at timestamptz;

-- İlişkiye dair, yalnızca sahibinin gördüğü kısa notlar (ilişki detayı).
create table if not exists relationship_notes (
  id uuid primary key default gen_random_uuid(),
  relationship_id uuid not null references relationships (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists relationship_notes_rel_idx on relationship_notes (relationship_id, created_at);

-- Emek defteri (labour_entries) 2026-10'da kaldırıldı; canlıdaki tablo
-- `drop table if exists labour_entries;` ile silinir.

-- İletişim formu (web /iletisim). E-posta gönderim servisi yok; mesajlar
-- burada durur, admin panelindeki "Mesajlar" sayfasından okunur.
create table if not exists contact_messages (
  id uuid primary key default gen_random_uuid(),
  topic text not null,
  message text not null,
  reply_email text,
  reference text,
  platform text not null default 'web',
  handled_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists contact_messages_created_idx on contact_messages (created_at desc);

alter table results enable row level security;
alter table comparisons enable row level security;
alter table events enable row level security;
alter table tests enable row level security;
alter table profiles enable row level security;
alter table push_tokens enable row level security;
alter table pulse_pairs enable row level security;
alter table pulse_checkins enable row level security;
alter table user_push_tokens enable row level security;
alter table claim_tokens enable row level security;
alter table predictions enable row level security;
alter table relationships enable row level security;
alter table relationship_notes enable row level security;
alter table contact_messages enable row level security;
-- Politika yok: yalnızca service-role key (backend) erişebilir.

-- Güvenlik cevabı hash'i veritabanında (pgcrypto bcrypt). API Cloudflare'in
-- ücretsiz Workers planına taşınıyor; orada istek başına 10 ms işlemci sınırı
-- var ve eski scrypt hash'i ~45 ms sürüyordu. Cevap önce normalize edilir
-- (baştaki/sondaki boşluk atılır, küçük harfe çevrilir), sonra SHA-256'sı
-- bcrypt'e verilir: bcrypt 72 bayttan sonrasını yok saydığı için uzun Türkçe
-- cevaplar kırpılmasın. Eski scrypt biçimindeki hash'ler ($2 ile başlamayan)
-- burada hiçbir zaman eşleşmez.
create extension if not exists pgcrypto with schema extensions;

create or replace function public.hash_security_answer(p_answer text)
returns text
language sql
volatile
set search_path = ''
as $$
  select extensions.crypt(
    encode(extensions.digest(lower(regexp_replace(p_answer, '^\s+|\s+$', '', 'g')), 'sha256'), 'hex'),
    extensions.gen_salt('bf', 10)
  );
$$;

-- Kullanıcı adı ve cevap eşleşirse profilin id'sini, eşleşmezse null döner.
create or replace function public.verify_security_answer(p_username text, p_answer text)
returns uuid
language sql
stable
set search_path = ''
as $$
  select p.id
  from public.profiles p
  where p.username = lower(p_username)
    and p.security_answer_hash like '$2%'
    and p.security_answer_hash = extensions.crypt(
      encode(extensions.digest(lower(regexp_replace(p_answer, '^\s+|\s+$', '', 'g')), 'sha256'), 'hex'),
      p.security_answer_hash
    )
  limit 1;
$$;

-- Supabase public şemadaki fonksiyonları varsayılan olarak anon ve
-- authenticated rollerine de açar. verify_security_answer herkese açık
-- olsaydı API'nin istek sınırını atlayıp cevap denemesi yapılabilirdi;
-- ikisini de yalnızca backend (service_role) çağırabilir.
revoke all on function public.hash_security_answer(text) from public, anon, authenticated;
revoke all on function public.verify_security_answer(text, text) from public, anon, authenticated;
grant execute on function public.hash_security_answer(text) to service_role;
grant execute on function public.verify_security_answer(text, text) to service_role;

-- Admin paneli istatistikleri veritabanında hesaplanır. API Cloudflare'in
-- ücretsiz Workers planına taşınıyor: orada istek başına 10 ms işlemci ve 50
-- dış istek sınırı var. Nest bu sayımları bütün satırları sayfa sayfa çekip
-- kendisi yapıyordu; burada tek sorguda dönerler. Hepsi yalnızca backend
-- (service_role) tarafından çağrılabilir. auth.users'ı okuyanlar security
-- definer: fonksiyon sahibinin (postgres) yetkisiyle çalışır.

-- GoTrue'nun (Supabase Auth admin API) tarih biçimi: UTC, mikro saniyeli,
-- sondaki sıfırlar atılmış. Admin "Kullanıcılar" sayfası eskiden tarihleri
-- admin API'den alıyordu, aynı biçim korunur.
create or replace function public.admin_gotrue_time(p_at timestamptz)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_at is null then null else
    rtrim(rtrim(to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), '0'), '.') || 'Z'
  end;
$$;

-- Olay adı başına olay ve farklı oturum sayısı (özet ve huni).
create or replace function public.admin_event_stats(
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_platform text default null
)
returns table (event_name text, event_count bigint, session_count bigint)
language sql
stable
set search_path = ''
as $$
  select e.name, count(*), count(distinct e.session_id)
  from public.events e
  where (p_from is null or e.created_at >= p_from)
    and (p_to is null or e.created_at <= p_to)
    and (p_platform is null or e.props->>'platform' = p_platform)
  group by e.name;
$$;

-- Günlük toplam: olaylar (isteğe bağlı ad ve platform), sonuçlar ya da
-- kıyaslamalar. Gün UTC'ye göre (Nest created_at'in ilk 10 karakterini alıyordu).
create or replace function public.admin_daily_counts(
  p_source text,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_name text default null,
  p_platform text default null
)
returns table (day date, day_count bigint)
language sql
stable
set search_path = ''
as $$
  with src as (
    select e.created_at from public.events e
    where p_source = 'events'
      and (p_name is null or e.name = p_name)
      and (p_platform is null or e.props->>'platform' = p_platform)
    union all
    select r.created_at from public.results r where p_source = 'results'
    union all
    select c.created_at from public.comparisons c where p_source = 'comparisons'
  )
  select (s.created_at at time zone 'UTC')::date, count(*)
  from src s
  where (p_from is null or s.created_at >= p_from)
    and (p_to is null or s.created_at <= p_to)
  group by 1
  order by 1;
$$;

create or replace function public.admin_results_by_test()
returns table (test_id text, result_count bigint)
language sql
stable
set search_path = ''
as $$
  select r.test_id, count(*) from public.results r group by r.test_id;
$$;

-- Admin "Mobil" sayfasının bütün sayıları. Tarih aralığı verilmezse tüm zaman.
-- Tahmin isabeti paylaşılan JS koduyla (evaluatePrediction) hesaplandığı için
-- burada yalnızca girdileri döner: her tahmin, tahmin edenin skoru ve karşı
-- tarafın skoru (kıyaslama yoksa null). Bir sonucun birden fazla kıyaslaması
-- varsa Nest'teki gibi id'si en büyük olan alınır.
create or replace function public.admin_mobile_summary(
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_checkin_from date default null,
  p_checkin_to date default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'users', (
      select jsonb_build_object(
        'total', count(*),
        'guests', count(*) filter (where coalesce(u.is_anonymous, false)),
        'registered', count(*) filter (where not coalesce(u.is_anonymous, false)),
        'newInRange', count(*) filter (
          where (p_from is null or u.created_at >= p_from) and (p_to is null or u.created_at <= p_to)),
        'newGuestsInRange', count(*) filter (
          where coalesce(u.is_anonymous, false)
            and (p_from is null or u.created_at >= p_from) and (p_to is null or u.created_at <= p_to))
      )
      from auth.users u
    ),
    'activeSessions', jsonb_build_object(
      'last7Days', (
        select count(distinct e.session_id) from public.events e
        where e.props->>'platform' = 'android' and e.created_at >= now() - interval '7 days'),
      'last30Days', (
        select count(distinct e.session_id) from public.events e
        where e.props->>'platform' = 'android' and e.created_at >= now() - interval '30 days')
    ),
    'pairs', (
      select jsonb_build_object(
        'activePairs', count(*) filter (where p.status = 'active'),
        'pendingPairs', count(*) filter (where p.status = 'pending'),
        'endedPairs', count(*) filter (where p.status = 'ended'),
        'endedInRange', count(*) filter (
          where p.status = 'ended'
            and (p_from is null or p.ended_at >= p_from) and (p_to is null or p.ended_at <= p_to))
      )
      from public.pulse_pairs p
    ),
    'checkins', (
      select jsonb_build_object(
        'checkinDays', count(*),
        'anyAnsweredDays', count(*) filter (where c.answer_a is not null or c.answer_b is not null),
        'bothAnsweredDays', count(*) filter (where c.answer_a is not null and c.answer_b is not null)
      )
      from public.pulse_checkins c
      where (p_checkin_from is null or c.checkin_date >= p_checkin_from)
        and (p_checkin_to is null or c.checkin_date <= p_checkin_to)
    ),
    'answerSources', coalesce((
      select jsonb_object_agg(s.source, s.n)
      from (
        select case when jsonb_typeof(e.props->'source') = 'string' then e.props->>'source' else 'belirtilmemiş' end as source,
               count(*) as n
        from public.events e
        where e.name = 'pulse_answer'
          and (p_from is null or e.created_at >= p_from) and (p_to is null or e.created_at <= p_to)
        group by 1
      ) s
    ), '{}'::jsonb),
    'usersWithToken', (select count(*) from public.user_push_tokens),
    -- Son 7 gün (İstanbul takvimi), yalnızca satırı olan günler; boş günleri API doldurur.
    'pushDays', coalesce((
      select jsonb_agg(jsonb_build_object('date', d.checkin_date, 'morningPairs', d.morning, 'eveningPeople', d.evening))
      from (
        select c.checkin_date,
               count(*) filter (where c.morning_push_sent_at is not null) as morning,
               count(c.evening_notified_a_at) + count(c.evening_notified_b_at) as evening
        from public.pulse_checkins c
        where c.checkin_date >= (now() at time zone 'Europe/Istanbul')::date - 6
        group by c.checkin_date
      ) d
    ), '[]'::jsonb),
    'relationships', (
      select jsonb_build_object(
        'total', count(*),
        'archived', count(*) filter (where r.archived_at is not null),
        'users', count(distinct r.user_id)
      )
      from public.relationships r
    ),
    'linkedResults', (select count(*) from public.results r where r.relationship_id is not null),
    'claimsCreated', (
      select count(*) from public.claim_tokens t
      where (p_from is null or t.created_at >= p_from) and (p_to is null or t.created_at <= p_to)),
    -- Nest'teki sorgunun aynısı: aralık verilmezse kullanılmamış kodlar da sayılır.
    'claimsRedeemed', (
      select count(*) from public.claim_tokens t
      where (p_from is null or t.claimed_at >= p_from) and (p_to is null or t.claimed_at <= p_to)),
    'predictions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'prediction', pr.dimensions,
        'own', own.score->'dimensions',
        'actual', partner.score->'dimensions'
      ))
      from public.predictions pr
      left join public.results own on own.id = pr.result_id
      left join lateral (
        select case when c.result_id_a = pr.result_id then c.result_id_b else c.result_id_a end as partner_id
        from public.comparisons c
        where c.result_id_a = pr.result_id or c.result_id_b = pr.result_id
        order by c.id desc
        limit 1
      ) cmp on true
      left join public.results partner on partner.id = cmp.partner_id
    ), '[]'::jsonb)
  );
$$;

-- Admin "Kullanıcılar" listesi ve detay satırı: kayıtlı hesaplar ve misafirler.
-- Kullanıcıya "yalnızca sen görürsün" denen içerik döndürülmez, yalnızca sayılar.
-- p_q: kullanıcı adında geçen metin ya da kimliğin başı (küçük harf, kırpılmış).
create or replace function public.admin_users(
  p_q text default null,
  p_type text default null,
  p_sort text default null,
  p_limit int default 25,
  p_offset int default 0,
  p_id uuid default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with base as (
    select u.id,
           u.created_at,
           u.last_sign_in_at,
           coalesce(u.is_anonymous, false) as guest,
           p.username as profile_username,
           u.raw_user_meta_data->>'username' as meta_username
    from auth.users u
    left join public.profiles p on p.id = u.id
    where (p_id is null or u.id = p_id)
      and (p_type is null or p_type = 'all'
           or (p_type = 'registered' and not coalesce(u.is_anonymous, false))
           or (p_type = 'guest' and coalesce(u.is_anonymous, false)))
      and (coalesce(p_q, '') = ''
           or position(p_q in lower(coalesce(p.username, ''))) > 0
           or left(u.id::text, length(p_q)) = p_q)
  ),
  page as (
    select b.*,
           row_number() over (
             order by case when p_sort = 'oldest' then b.created_at end asc,
                      case when p_sort is distinct from 'oldest' then b.created_at end desc
           ) as rn
    from base b
    order by rn
    limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pg.id,
        'username', case when pg.guest then null else coalesce(pg.profile_username, pg.meta_username) end,
        'guest', pg.guest,
        'createdAt', public.admin_gotrue_time(pg.created_at),
        'lastSignInAt', public.admin_gotrue_time(pg.last_sign_in_at),
        'resultCount', (select count(*) from public.results r where r.user_id = pg.id),
        -- Birden fazla eşleşmesi olabilir; öncelik aktif, bekleyen, biten, en yeni önce.
        'pulse', coalesce((
          select pp.status from public.pulse_pairs pp
          where pp.user_id_a = pg.id or pp.user_id_b = pg.id
          order by array_position(array['active', 'pending', 'ended'], pp.status), pp.created_at desc
          limit 1), 'none'),
        'relationshipCount', (select count(*) from public.relationships rl where rl.user_id = pg.id),
        'hasPushToken', exists (select 1 from public.user_push_tokens t where t.user_id = pg.id)
      ) order by pg.rn)
      from page pg
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.admin_gotrue_time(timestamptz) from public, anon, authenticated;
revoke all on function public.admin_event_stats(timestamptz, timestamptz, text) from public, anon, authenticated;
revoke all on function public.admin_daily_counts(text, timestamptz, timestamptz, text, text) from public, anon, authenticated;
revoke all on function public.admin_results_by_test() from public, anon, authenticated;
revoke all on function public.admin_mobile_summary(timestamptz, timestamptz, date, date) from public, anon, authenticated;
revoke all on function public.admin_users(text, text, text, int, int, uuid) from public, anon, authenticated;
grant execute on function public.admin_gotrue_time(timestamptz) to service_role;
grant execute on function public.admin_event_stats(timestamptz, timestamptz, text) to service_role;
grant execute on function public.admin_daily_counts(text, timestamptz, timestamptz, text, text) to service_role;
grant execute on function public.admin_results_by_test() to service_role;
grant execute on function public.admin_mobile_summary(timestamptz, timestamptz, date, date) to service_role;
grant execute on function public.admin_users(text, text, text, int, int, uuid) to service_role;
