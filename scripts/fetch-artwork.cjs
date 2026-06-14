const fs = require('fs');
const path = require('path');
const https = require('https');

const playlistPath = path.join(__dirname, '../audio/playlist.json');
const playlist = JSON.parse(fs.readFileSync(playlistPath, 'utf8'));

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
         try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function updatePlaylist() {
  let updatedCount = 0;
  for (let i = 0; i < playlist.length; i++) {
    const track = playlist[i];
    if (!track.art) {
      // Clean up title for better search (removing parentheses and their contents like "Official Video")
      let cleanTitle = track.title.replace(/\(.*?\)/g, '').trim();
      let query = encodeURIComponent(`${track.artist} ${cleanTitle}`);
      
      const url = `https://itunes.apple.com/search?term=${query}&entity=song&limit=1`;
      try {
        const data = await fetchJson(url);
        if (data.results && data.results.length > 0) {
          const result = data.results[0];
          track.artist = result.artistName || track.artist;
          track.title = result.trackName || track.title;
          track.album = result.collectionName || track.album;
          
          if (result.artworkUrl100) {
             // Apple Music returns 100x100 images, replacing it with 600x600 gets high quality
             track.art = result.artworkUrl100.replace('100x100bb.jpg', '600x600bb.jpg');
          }
          console.log(`✓ Bulundu: ${track.title} - ${track.artist}`);
          updatedCount++;
        } else {
          console.log(`x Bulunamadi: ${track.title} - ${track.artist}`);
        }
      } catch (e) {
        console.error(`! Hata oluştu: ${track.title}:`, e.message);
      }
      // Rate limit yememek için kısa bir bekleme
      await new Promise(r => setTimeout(r, 400));
    }
  }
  
  fs.writeFileSync(playlistPath, JSON.stringify(playlist, null, 2), 'utf8');
  console.log(`\nİşlem tamamlandı! Toplam güncellenen şarkı: ${updatedCount}`);
}

updatePlaylist();