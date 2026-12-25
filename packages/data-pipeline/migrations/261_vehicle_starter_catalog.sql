-- The starter vehicle catalog, hand-made: common makes and models, aircraft families and variants,
-- vessel types, and train types, builders and families.
INSERT INTO vehicle_subjects (kind, level, name, synonyms)
SELECT 'car', 'make', name, syn FROM (VALUES
  ('Alfa Romeo', '{}'::text[]), ('Aston Martin', '{}'), ('Audi', '{}'), ('BMW', '{}'), ('Bugatti', '{}'),
  ('Chevrolet', '{Chevy}'), ('Dodge', '{}'), ('Ferrari', '{}'), ('Ford', '{}'), ('Honda', '{}'), ('Jaguar', '{}'),
  ('Lamborghini', '{Lambo}'), ('Land Rover', '{}'), ('Lotus', '{}'), ('Mazda', '{}'), ('McLaren', '{}'),
  ('Mercedes-Benz', '{Mercedes}'), ('Mini', '{}'), ('Mitsubishi', '{}'), ('Nissan', '{}'), ('Porsche', '{}'),
  ('Subaru', '{}'), ('Tesla', '{}'), ('Toyota', '{}'), ('Volkswagen', '{VW}'), ('Volvo', '{}')
) v(name, syn);

INSERT INTO vehicle_subjects (kind, level, name, synonyms, parent_id)
SELECT 'car', 'model', v.name, v.syn, p.id FROM (VALUES
  ('Alfa Romeo', 'Giulia', '{}'::text[]), ('Alfa Romeo', '4C', '{}'), ('Alfa Romeo', 'Spider', '{}'),
  ('Aston Martin', 'DB5', '{}'), ('Aston Martin', 'DB11', '{}'), ('Aston Martin', 'Vantage', '{}'),
  ('Aston Martin', 'Valkyrie', '{}'),
  ('Audi', 'R8', '{}'), ('Audi', 'RS 6', '{RS6}'), ('Audi', 'TT', '{}'), ('Audi', 'Quattro', '{}'),
  ('BMW', '3 Series', '{E30,E36,E46,E90,F30,G20}'), ('BMW', 'M3', '{}'), ('BMW', '5 Series', '{}'), ('BMW', 'M5', '{}'),
  ('BMW', 'Z4', '{}'), ('BMW', 'i8', '{}'), ('BMW', '2002', '{}'),
  ('Bugatti', 'Veyron', '{}'), ('Bugatti', 'Chiron', '{}'), ('Bugatti', 'Type 35', '{}'),
  ('Chevrolet', 'Corvette', '{}'), ('Chevrolet', 'Camaro', '{}'), ('Chevrolet', 'Bel Air', '{}'),
  ('Chevrolet', 'Silverado', '{}'),
  ('Dodge', 'Challenger', '{}'), ('Dodge', 'Charger', '{}'), ('Dodge', 'Viper', '{}'),
  ('Ferrari', '488 GTB', '{}'), ('Ferrari', 'F8 Tributo', '{}'), ('Ferrari', 'SF90 Stradale', '{SF90}'),
  ('Ferrari', '296 GTB', '{}'), ('Ferrari', 'Roma', '{}'), ('Ferrari', '812 Superfast', '{}'),
  ('Ferrari', 'LaFerrari', '{}'), ('Ferrari', 'F40', '{}'), ('Ferrari', 'Testarossa', '{}'), ('Ferrari', 'Enzo', '{}'),
  ('Ford', 'Mustang', '{}'), ('Ford', 'GT', '{}'), ('Ford', 'F-150', '{F150}'), ('Ford', 'Focus RS', '{}'),
  ('Ford', 'Escort', '{}'), ('Ford', 'Model T', '{}'),
  ('Honda', 'Civic', '{}'), ('Honda', 'NSX', '{}'), ('Honda', 'S2000', '{}'), ('Honda', 'Integra', '{}'),
  ('Jaguar', 'E-Type', '{}'), ('Jaguar', 'F-Type', '{}'), ('Jaguar', 'D-Type', '{}'), ('Jaguar', 'XJ', '{}'),
  ('Lamborghini', 'Huracán', '{Huracan}'), ('Lamborghini', 'Aventador', '{}'), ('Lamborghini', 'Urus', '{}'),
  ('Lamborghini', 'Revuelto', '{}'), ('Lamborghini', 'Countach', '{}'), ('Lamborghini', 'Miura', '{}'),
  ('Land Rover', 'Defender', '{}'), ('Land Rover', 'Range Rover', '{}'), ('Land Rover', 'Discovery', '{}'),
  ('Lotus', 'Elise', '{}'), ('Lotus', 'Exige', '{}'), ('Lotus', 'Evora', '{}'), ('Lotus', 'Emira', '{}'),
  ('Mazda', 'MX-5', '{Miata,MX5}'), ('Mazda', 'RX-7', '{RX7}'), ('Mazda', 'RX-8', '{RX8}'), ('Mazda', '787B', '{}'),
  ('McLaren', '720S', '{}'), ('McLaren', '750S', '{}'), ('McLaren', 'Artura', '{}'), ('McLaren', 'P1', '{}'),
  ('McLaren', 'F1', '{}'), ('McLaren', 'Senna', '{}'),
  ('Mercedes-Benz', 'G-Class', '{G-Wagen}'), ('Mercedes-Benz', 'SL', '{}'), ('Mercedes-Benz', 'AMG GT', '{}'),
  ('Mercedes-Benz', '300 SL', '{}'), ('Mercedes-Benz', 'S-Class', '{}'),
  ('Mini', 'Cooper', '{}'),
  ('Mitsubishi', 'Lancer Evolution', '{}'), ('Mitsubishi', 'Pajero', '{}'),
  ('Nissan', 'GT-R', '{R35}'), ('Nissan', 'Skyline', '{R32,R33,R34}'), ('Nissan', 'Silvia', '{S13,S14,S15}'),
  ('Nissan', 'Z', '{370Z,350Z}'),
  ('Porsche', '911', '{992,991,997,996,993,964}'), ('Porsche', 'Cayman', '{}'), ('Porsche', 'Boxster', '{}'),
  ('Porsche', 'Taycan', '{}'), ('Porsche', 'Cayenne', '{}'), ('Porsche', '918 Spyder', '{}'),
  ('Porsche', 'Carrera GT', '{}'),
  ('Subaru', 'Impreza', '{WRX,STI}'), ('Subaru', 'BRZ', '{}'),
  ('Tesla', 'Model S', '{}'), ('Tesla', 'Model 3', '{}'), ('Tesla', 'Model X', '{}'), ('Tesla', 'Model Y', '{}'),
  ('Tesla', 'Cybertruck', '{}'),
  ('Toyota', 'Supra', '{}'), ('Toyota', 'GR Yaris', '{}'), ('Toyota', 'Corolla', '{AE86}'),
  ('Toyota', 'Land Cruiser', '{}'), ('Toyota', 'Hilux', '{}'), ('Toyota', '2000GT', '{}'),
  ('Volkswagen', 'Golf', '{GTI}'), ('Volkswagen', 'Beetle', '{}'), ('Volkswagen', 'Type 2', '{Kombi}'),
  ('Volkswagen', 'Polo', '{}'),
  ('Volvo', '240', '{}'), ('Volvo', 'XC90', '{}')
) v(make, name, syn)
JOIN vehicle_subjects p ON p.kind = 'car' AND p.level = 'make' AND p.name = v.make;

INSERT INTO vehicle_subjects (kind, level, name, synonyms)
SELECT 'aircraft', 'manufacturer', name, syn FROM (VALUES
  ('Airbus', '{}'::text[]), ('ATR', '{}'), ('Boeing', '{}'), ('Bombardier', '{}'), ('Cessna', '{}'),
  ('Dassault', '{}'), ('De Havilland Canada', '{}'), ('Embraer', '{}'), ('Eurofighter', '{}'), ('Lockheed Martin', '{}'),
  ('McDonnell Douglas', '{}'), ('Piper', '{}'), ('Robinson', '{}'), ('Saab', '{}'), ('Sikorsky', '{}'),
  ('Supermarine', '{}'), ('North American', '{}'), ('Douglas', '{}'), ('Antonov', '{}'), ('Bell', '{}')
) v(name, syn);

INSERT INTO vehicle_subjects (kind, level, name, synonyms, parent_id)
SELECT 'aircraft', 'family', v.name, v.syn, p.id FROM (VALUES
  ('Airbus', 'A220', '{}'::text[]), ('Airbus', 'A320 family', '{A320}'), ('Airbus', 'A330', '{}'),
  ('Airbus', 'A340', '{}'), ('Airbus', 'A350', '{}'), ('Airbus', 'A380', '{A388}'), ('Airbus', 'A400M', '{}'),
  ('ATR', 'ATR 42', '{AT42}'), ('ATR', 'ATR 72', '{AT72,AT76}'),
  ('Boeing', '707', '{}'), ('Boeing', '727', '{}'), ('Boeing', '737', '{}'), ('Boeing', '747', '{Jumbo Jet}'),
  ('Boeing', '757', '{B752}'), ('Boeing', '767', '{}'), ('Boeing', '777', '{}'), ('Boeing', '787 Dreamliner', '{787}'),
  ('Boeing', 'B-52 Stratofortress', '{B-52}'), ('Boeing', 'CH-47 Chinook', '{CH47}'),
  ('Bombardier', 'CRJ', '{}'), ('Bombardier', 'Global', '{}'),
  ('Cessna', '172 Skyhawk', '{C172}'), ('Cessna', '182 Skylane', '{C182}'), ('Cessna', '208 Caravan', '{C208}'),
  ('Cessna', 'Citation', '{}'),
  ('Dassault', 'Rafale', '{}'), ('Dassault', 'Mirage 2000', '{}'), ('Dassault', 'Falcon', '{}'),
  ('De Havilland Canada', 'Dash 8', '{DH8D,Q400}'), ('De Havilland Canada', 'DHC-6 Twin Otter', '{DHC6}'),
  ('Embraer', 'E-Jet', '{}'), ('Embraer', 'E-Jet E2', '{}'), ('Embraer', 'ERJ 145', '{E145}'),
  ('Embraer', 'Phenom 300', '{E55P}'),
  ('Eurofighter', 'Typhoon', '{}'),
  ('Lockheed Martin', 'F-35 Lightning II', '{F-35}'), ('Lockheed Martin', 'F-16 Fighting Falcon', '{F-16}'),
  ('Lockheed Martin', 'F-22 Raptor', '{F-22}'), ('Lockheed Martin', 'C-130 Hercules', '{C-130,C130}'),
  ('McDonnell Douglas', 'F-15 Eagle', '{F-15}'), ('McDonnell Douglas', 'F/A-18 Hornet', '{F-18,FA-18}'),
  ('McDonnell Douglas', 'MD-11', '{MD11}'), ('McDonnell Douglas', 'DC-10', '{DC10}'),
  ('Douglas', 'DC-3', '{C-47}'),
  ('Piper', 'PA-28 Cherokee', '{PA-28,P28A}'), ('Piper', 'PA-18 Super Cub', '{PA-18}'),
  ('Robinson', 'R44', '{}'), ('Robinson', 'R22', '{}'),
  ('Saab', 'JAS 39 Gripen', '{Gripen}'),
  ('Sikorsky', 'UH-60 Black Hawk', '{UH-60,Black Hawk}'), ('Sikorsky', 'S-92', '{}'),
  ('Supermarine', 'Spitfire', '{}'),
  ('North American', 'P-51 Mustang', '{P-51}'),
  ('Antonov', 'An-124 Ruslan', '{An-124}'), ('Antonov', 'An-225 Mriya', '{An-225}'),
  ('Bell', '206 JetRanger', '{B06}'), ('Bell', '412', '{}')
) v(maker, name, syn)
JOIN vehicle_subjects p ON p.kind = 'aircraft' AND p.level = 'manufacturer' AND p.name = v.maker;

INSERT INTO vehicle_subjects (kind, level, name, synonyms, parent_id)
SELECT 'aircraft', 'variant', v.name, v.syn, f.id FROM (VALUES
  ('Airbus', 'A220', 'A220-100', '{BCS1}'::text[]), ('Airbus', 'A220', 'A220-300', '{BCS3}'),
  ('Airbus', 'A320 family', 'A319', '{}'), ('Airbus', 'A320 family', 'A320ceo', '{}'),
  ('Airbus', 'A320 family', 'A320neo', '{A20N}'), ('Airbus', 'A320 family', 'A321', '{}'),
  ('Airbus', 'A320 family', 'A321neo', '{A21N}'),
  ('Airbus', 'A330', 'A330-200', '{A332}'), ('Airbus', 'A330', 'A330-300', '{A333}'),
  ('Airbus', 'A330', 'A330-900neo', '{A339}'),
  ('Airbus', 'A350', 'A350-900', '{A359}'), ('Airbus', 'A350', 'A350-1000', '{A35K}'),
  ('Boeing', '737', '737-700', '{B737}'), ('Boeing', '737', '737-800', '{B738}'), ('Boeing', '737', '737-900', '{B739}'),
  ('Boeing', '737', '737 MAX 8', '{B38M}'), ('Boeing', '737', '737 MAX 9', '{B39M}'),
  ('Boeing', '747', '747-400', '{B744}'), ('Boeing', '747', '747-8', '{B748}'),
  ('Boeing', '767', '767-300', '{B763}'),
  ('Boeing', '777', '777-200', '{B772}'), ('Boeing', '777', '777-300ER', '{B77W}'), ('Boeing', '777', '777F', '{B77L}'),
  ('Boeing', '787 Dreamliner', '787-8', '{B788}'), ('Boeing', '787 Dreamliner', '787-9', '{B789}'),
  ('Boeing', '787 Dreamliner', '787-10', '{B78X}'),
  ('Bombardier', 'CRJ', 'CRJ200', '{CRJ2}'), ('Bombardier', 'CRJ', 'CRJ700', '{CRJ7}'),
  ('Bombardier', 'CRJ', 'CRJ900', '{CRJ9}'),
  ('Embraer', 'E-Jet', 'E170', '{E170}'), ('Embraer', 'E-Jet', 'E175', '{E75L}'),
  ('Embraer', 'E-Jet', 'E190', '{E190}'), ('Embraer', 'E-Jet', 'E195', '{E195}')
) v(maker, family, name, syn)
JOIN vehicle_subjects m ON m.kind = 'aircraft' AND m.level = 'manufacturer' AND m.name = v.maker
JOIN vehicle_subjects f ON f.parent_id = m.id AND f.name = v.family;

INSERT INTO vehicle_subjects (kind, level, name, synonyms)
SELECT 'boat', 'type', name, syn FROM (VALUES
  ('Aircraft carrier', '{}'::text[]), ('Bulk carrier', '{}'), ('Container ship', '{}'), ('Cruise ship', '{}'),
  ('Ferry', '{}'), ('Fishing boat', '{Trawler}'), ('Hovercraft', '{}'), ('Icebreaker', '{}'), ('Lifeboat', '{}'),
  ('Paddle steamer', '{}'), ('Sailboat', '{Sailing boat}'), ('Motor yacht', '{Superyacht}'),
  ('Speedboat', '{}'), ('Submarine', '{}'), ('Tall ship', '{}'), ('Tanker', '{}'), ('Tugboat', '{Tug}'),
  ('Warship', '{Frigate,Destroyer}')
) v(name, syn);

-- Train types: what a photo shows when its builder isn't known.
INSERT INTO vehicle_subjects (kind, level, name, synonyms)
SELECT 'train', 'type', name, syn FROM (VALUES
  ('Steam locomotive', '{}'::text[]), ('Diesel locomotive', '{}'), ('Electric locomotive', '{}'),
  ('Multiple unit', '{DMU,EMU}'), ('High-speed train', '{}'), ('Freight train', '{}'), ('Tram', '{Streetcar}'),
  ('Metro', '{Subway,Underground}'), ('Monorail', '{}'), ('Funicular', '{}')
) v(name, syn);

INSERT INTO vehicle_subjects (kind, level, name, synonyms)
SELECT 'train', 'manufacturer', name, syn FROM (VALUES
  ('Siemens', '{}'::text[]), ('Alstom', '{}'), ('Stadler', '{}'), ('EMD', '{Electro-Motive}'), ('GE', '{}'),
  ('Bombardier', '{}'), ('Hitachi', '{}'), ('CAF', '{}'), ('Kawasaki', '{}'), ('English Electric', '{}'),
  ('BREL', '{}'), ('CRRC', '{}')
) v(name, syn);

-- British Rail classes are families named "Class 66"; a bare number is never a synonym.
INSERT INTO vehicle_subjects (kind, level, name, synonyms, parent_id)
SELECT 'train', 'family', v.name, v.syn, p.id FROM (VALUES
  ('Siemens', 'Vectron', '{}'::text[]), ('Siemens', 'Desiro', '{}'), ('Siemens', 'Velaro', '{ICE 3}'),
  ('Siemens', 'Charger', '{}'),
  ('Alstom', 'TGV', '{}'), ('Alstom', 'Pendolino', '{}'), ('Alstom', 'Coradia', '{}'), ('Alstom', 'Citadis', '{}'),
  ('Stadler', 'FLIRT', '{}'), ('Stadler', 'KISS', '{}'), ('Stadler', 'Tango', '{}'),
  ('EMD', 'SD70', '{SD70ACe,SD70MAC}'), ('EMD', 'GP38', '{GP38-2}'), ('EMD', 'Class 66', '{}'),
  ('GE', 'Evolution Series', '{ES44AC,ES44DC}'), ('GE', 'Dash 9', '{C44-9W}'),
  ('Bombardier', 'TRAXX', '{}'), ('Bombardier', 'Flexity', '{}'), ('Bombardier', 'Talent', '{}'),
  ('Hitachi', 'Class 800', '{IET}'), ('Hitachi', 'Class 395', '{Javelin}'),
  ('CAF', 'Civity', '{}'), ('CAF', 'Urbos', '{}'),
  ('Kawasaki', 'N700 Series', '{N700}'), ('Kawasaki', 'E5 Series', '{}'),
  ('English Electric', 'Class 37', '{}'), ('English Electric', 'Class 55', '{Deltic}'),
  ('BREL', 'Class 43', '{HST,InterCity 125}'),
  ('CRRC', 'Fuxing', '{CR400}')
) v(builder, name, syn)
JOIN vehicle_subjects p ON p.kind = 'train' AND p.level = 'manufacturer' AND p.name = v.builder;
