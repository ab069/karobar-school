create table school_settings (
  id           int primary key default 1 check (id = 1),
  due_day      int not null default 10 check (due_day between 1 and 28), -- fees are late from the next day
  late_fee     bigint not null default 0 check (late_fee >= 0),
  days_off     int[] not null default '{0}', -- every week, 0 is Sunday
  bank_details text not null default '', -- printed on the bank's copy of a fee slip
  grades       jsonb not null default '[{"name":"A+","from":80},{"name":"A","from":70},{"name":"B","from":60},{"name":"C","from":50},{"name":"D","from":40},{"name":"F","from":0}]'
);
insert into school_settings default values;

-- A school year runs until the next one starts, so every day belongs to exactly one.
create table school_years (
  id     uuid primary key default uuidv7(),
  name   text not null unique check (name <> ''),
  starts date not null unique
);
insert into school_years (name, starts)
  select to_char(y, 'YYYY') || '-' || to_char(y + interval '1 year', 'YY'), y + interval '3 months'
  from (select date_trunc('year', now() - interval '3 months') as y) this;

create table classes (
  id        uuid primary key default uuidv7(),
  branch_id uuid not null references branches (id),
  name      text not null check (name <> ''),
  position  int not null default 0, -- youngest first, so the app knows which class comes next
  active    boolean not null default true,
  unique (branch_id, name)
);
create table sections (
  id         uuid primary key default uuidv7(),
  class_id   uuid not null references classes (id),
  name       text not null check (name <> ''),
  teacher_id uuid references staff (id), -- the class teacher
  active     boolean not null default true,
  unique (class_id, name)
);
create index on sections (teacher_id);

-- Marks are whole tenths, so 17.5 is 175.
create table subjects (
  id       uuid primary key default uuidv7(),
  class_id uuid not null references classes (id),
  name     text not null check (name <> ''),
  total    int not null default 1000 check (total between 10 and 10000),
  pass     int not null default 330 check (pass between 0 and total),
  active   boolean not null default true,
  unique (class_id, name)
);
-- Who teaches a subject in a section.
create table teaching (
  section_id uuid not null references sections (id),
  subject_id uuid not null references subjects (id),
  teacher_id uuid not null references staff (id),
  primary key (section_id, subject_id)
);
create index on teaching (teacher_id);

-- A family is a core customer: brothers and sisters share one account and one bill.
create table families (
  id        uuid primary key references customers (id),
  branch_id uuid not null references branches (id)
);
create index on families (branch_id);

create table students (
  id              uuid primary key, -- made by the browser, so a retry can't admit a child twice
  branch_id       uuid not null references branches (id),
  family_id       uuid not null references families (id),
  number          text not null check (number <> ''), -- admission number
  name            text not null check (name <> ''),
  born            date not null,
  sex             text not null check (sex in ('boy', 'girl')),
  admitted_on     date not null,
  left_on         date, -- the last day at school
  left_reason     text not null default '',
  health_note     text not null default '',
  collectors      text not null default '', -- who may take the child home
  discount_kind   text check (discount_kind in ('rupees', 'percent')),
  discount_value  bigint not null default 0 check (discount_value >= 0), -- paisa, or thousandths of a percent
  discount_reason text not null default '',
  created_at      timestamptz not null default now(),
  check (born < admitted_on),
  check (left_on >= admitted_on),
  check ((left_on is null) = (left_reason = '')),
  check ((discount_kind is null) = (discount_value = 0) and (discount_kind is null) = (discount_reason = '')),
  check (discount_kind <> 'percent' or discount_value <= 100000)
);
create unique index one_admission_number on students (branch_id, lower(number));
create index on students (family_id);

-- Which section a student was in, year by year.
create table enrolments (
  student_id uuid not null references students (id),
  year_id    uuid not null references school_years (id),
  section_id uuid not null references sections (id),
  primary key (student_id, year_id)
);
create index on enrolments (section_id);

/* Where each student is on a day. Someone not moved up yet stays in last year's section, so nobody disappears. */
create function enrolled_on(day date) returns table (student_id uuid, section_id uuid, year_id uuid) language sql stable as $$
  select distinct on (e.student_id) e.student_id, e.section_id, e.year_id
  from enrolments e join school_years y on y.id = e.year_id
  where y.starts <= day order by e.student_id, y.starts desc
$$;
create function school_today() returns date language sql stable as 'select (now() at time zone timezone)::date from settings';
/* The school year a day belongs to. Before the first year starts, that is the first one. */
create function year_on(day date) returns uuid language sql stable as $$
  select id from school_years order by starts <= day desc, case when starts <= day then starts end desc, starts limit 1
$$;
/* Who has no place yet in the year that starts on a day, and the section they would move up from. */
create function to_move(starting date) returns table (student_id uuid, section_id uuid) language sql stable as $$
  select e.student_id, e.section_id from enrolled_on(starting - 1) e join students st on st.id = e.student_id
  where (st.left_on is null or st.left_on >= starting)
    and not exists (select from enrolments n join school_years y on y.id = n.year_id where n.student_id = st.id and y.starts >= starting)
$$;

-- A section can be moved more than once: the next time takes those who joined or came back since.
create table year_moves (
  id         uuid primary key,
  section_id uuid not null references sections (id),
  year_id    uuid not null references school_years (id), -- the year moved into
  staff_id   uuid not null references staff (id),
  up         int not null,
  stayed     int not null,
  gone       int not null,
  at         timestamptz not null default now()
);
create index on year_moves (section_id, year_id);

create table holidays (
  branch_id uuid not null references branches (id),
  day       date not null,
  name      text not null check (name <> ''),
  primary key (branch_id, day)
);

create table attendance_days (
  section_id uuid not null references sections (id),
  day        date not null,
  version    int not null default 1, -- goes up with each save, so two people can't overwrite each other unseen
  marked_by  uuid not null references staff (id),
  marked_at  timestamptz not null default now(),
  primary key (section_id, day)
);
create table attendance (
  student_id uuid not null references students (id),
  day        date not null,
  section_id uuid not null,
  mark       text not null check (mark in ('present', 'absent', 'late', 'leave')),
  primary key (student_id, day),
  foreign key (section_id, day) references attendance_days (section_id, day)
);
create index on attendance (section_id, day);

-- Fees. Each head says who pays it and when; each class says how much.
create table fee_heads (
  id       uuid primary key default uuidv7(),
  name     text not null unique check (name <> ''),
  kind     text not null check (kind in ('everyone', 'chosen', 'once', 'asked')),
  position int generated always as identity,
  active   boolean not null default true
);
insert into fee_heads (name, kind) values
  ('Monthly fee', 'everyone'), ('Admission fee', 'once'), ('Transport', 'chosen'), ('Computer', 'chosen'), ('Exam fee', 'asked');
create table class_fees (
  class_id uuid not null references classes (id),
  head_id  uuid not null references fee_heads (id),
  amount   bigint not null check (amount > 0),
  primary key (class_id, head_id)
);
-- The 'chosen' and 'once' heads a student pays.
create table student_heads (
  student_id uuid not null references students (id),
  head_id    uuid not null references fee_heads (id),
  primary key (student_id, head_id)
);

-- One press of "Create fees" or "Add late fees".
create table fee_runs (
  id        uuid primary key,
  branch_id uuid not null references branches (id),
  kind      text not null check (kind in ('fees', 'late')),
  month     date not null check (extract(day from month) = 1),
  bills     int not null,
  total     bigint not null,
  staff_id  uuid not null references staff (id),
  at        timestamptz not null default now()
);
create table fee_bills (
  sale_id   uuid primary key references sales (id),
  run_id    uuid not null references fee_runs (id),
  family_id uuid not null references families (id),
  month     date not null check (extract(day from month) = 1),
  kind      text not null check (kind in ('fees', 'late')),
  due       date, -- the last day to pay, as printed on the slip. A late fee is due at once.
  check ((kind = 'fees') = (due is not null))
);
create index on fee_bills (family_id, month);
create unique index one_late_fee_a_month on fee_bills (family_id, month) where kind = 'late';
create table fee_charges (
  line_id    uuid not null unique references sale_lines (id),
  student_id uuid not null references students (id),
  head_id    uuid not null references fee_heads (id),
  month      date not null check (extract(day from month) = 1),
  sale_id    uuid not null references fee_bills (sale_id),
  section_id uuid not null references sections (id),
  gross      bigint not null check (gross > 0),
  discount   bigint not null check (discount between 0 and gross),
  reason     text not null default '', -- why there was a discount
  again      int not null check (again >= 0), -- how many earlier charges of this fee were refunded
  primary key (student_id, head_id, month, again) -- what makes a fee impossible to charge twice
);
create index on fee_charges (sale_id);
/* Every fee is one whole line (1000 thousandths) of a bill. Once that is refunded in full, the fee doesn't count any more. */
create view standing_charges as select x.* from fee_charges x
  where coalesce((select -sum(r.qty) from sale_lines r where r.refund_of_line = x.line_id), 0) < 1000;
create table fee_receipts (
  payment_id uuid primary key references customer_payments (id),
  number     bigint generated always as identity unique
);

create table exams (
  id        uuid primary key,
  branch_id uuid not null references branches (id),
  year_id   uuid not null references school_years (id),
  name      text not null check (name <> ''),
  starts    date not null,
  ends      date not null,
  unique (branch_id, year_id, name),
  check (ends >= starts)
);
create table exam_papers (
  exam_id    uuid not null references exams (id),
  subject_id uuid not null references subjects (id),
  total      int not null check (total between 10 and 10000),
  pass       int not null check (pass between 0 and total),
  primary key (exam_id, subject_id)
);
create table marks (
  exam_id    uuid not null,
  subject_id uuid not null,
  student_id uuid not null references students (id),
  section_id uuid not null references sections (id), -- where the student sat it
  marks      int check (marks >= 0), -- empty for someone who was absent, which is not the same as zero
  primary key (exam_id, subject_id, student_id),
  foreign key (exam_id, subject_id) references exam_papers (exam_id, subject_id)
);
create index on marks (exam_id, section_id);
create table exam_locks (
  exam_id    uuid not null references exams (id),
  section_id uuid not null references sections (id),
  staff_id   uuid not null references staff (id),
  card       jsonb not null, -- names, papers, grades and attendance as they were, so nothing can rewrite a result card already handed out
  at         timestamptz not null default now(),
  primary key (exam_id, section_id)
);

do $$
declare t text;
begin
  foreach t in array array['year_moves', 'fee_runs', 'fee_bills', 'fee_charges', 'fee_receipts'] loop
    execute format('create trigger append_only before update or delete or truncate on %I
      for each statement execute function forbid_change()', t);
  end loop;
end $$;
