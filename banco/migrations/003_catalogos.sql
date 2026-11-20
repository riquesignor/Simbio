-- ═══════════════════════════════════════════════════════════════════════════
-- Simbio · 003_catalogos.sql
-- Catálogos fixos, copiados do app atual:
--   matérias  → MATERIA_AREA de src/screens/Perfil.tsx
--   cosméticos → COSMETICOS de src/constants/cosmeticos.ts
-- Imagens e ajustes de posição dos cosméticos continuam no app (são visuais).
-- ═══════════════════════════════════════════════════════════════════════════

INSERT INTO materias (nome, area) VALUES
  ('Matemática', 'exatas'), ('Física', 'exatas'), ('Química', 'exatas'),
  ('Cálculo', 'exatas'), ('Estatística', 'exatas'),
  ('História', 'humanas'), ('Geografia', 'humanas'), ('Filosofia', 'humanas'),
  ('Sociologia', 'humanas'), ('Atualidades', 'humanas'),
  ('Biologia', 'biologicas'), ('Ciências', 'biologicas'),
  ('Anatomia', 'biologicas'), ('Ecologia', 'biologicas'),
  ('Português', 'linguagens'), ('Literatura', 'linguagens'), ('Redação', 'linguagens'),
  ('Inglês', 'linguagens'), ('Espanhol', 'linguagens'),
  ('Gramática', 'linguagens'), ('Artes', 'linguagens'),
  ('Programação', 'tecnologia'), ('Lógica', 'tecnologia'), ('Robótica', 'tecnologia'),
  ('Banco de Dados', 'tecnologia'), ('Web', 'tecnologia'), ('Python', 'tecnologia')
ON CONFLICT (nome) DO NOTHING;

INSERT INTO cosmeticos (id, nome, categoria, ancora, preco, prestigio, animal_minimo, cor) VALUES
  ('chapeu_bone',    'Boné',              'chapeu',    'cabeca',  15,  false, NULL,       NULL),
  ('chapeu_cartola', 'Cartola',           'chapeu',    'cabeca',  30,  false, NULL,       NULL),
  ('chapeu_capelo',  'Capelo',            'chapeu',    'cabeca',  40,  false, NULL,       NULL),
  ('chapeu_coroa',   'Coroa Real',        'chapeu',    'cabeca',  80,  true,  'tubarao',  NULL),
  ('acs_oculos',     'Óculos Escuros',    'acessorio', 'olhos',   20,  false, NULL,       NULL),
  ('acs_monoculo',   'Monóculo de Sábio', 'acessorio', 'olhos',   60,  true,  'leopardo', NULL),
  ('acs_laco',       'Laço',              'acessorio', 'pescoco', 15,  false, NULL,       NULL),
  ('acs_colar',      'Colar',             'acessorio', 'pescoco', 25,  false, NULL,       NULL),
  ('mol_prata',      'Moldura Prata',     'moldura',   'moldura', 20,  false, NULL,       '#C0C0C0'),
  ('mol_ouro',       'Moldura Ouro',      'moldura',   'moldura', 50,  false, NULL,       '#FFD700'),
  ('mol_diamante',   'Moldura Diamante',  'moldura',   'moldura', 100, true,  'gaviao',   '#4FC3F7')
ON CONFLICT (id) DO NOTHING;
