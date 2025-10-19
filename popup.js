document.addEventListener('DOMContentLoaded', function() {
  const exportBtn = document.getElementById('exportBtn');
  const status = document.getElementById('status');

  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      if (status) status.textContent = 'Generating ICS file...';
      
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          function: () => {
            return scrapeAndBuildIcsInPage('America/Toronto', true, true);
          }
        });
        
        const result = results[0].result;
        
        if (result.error) {
          if (status) status.textContent = 'Error: ' + result.error;
          return;
        }
        
        const blob = new Blob([result.ics], { type: 'text/calendar' });
        const url = URL.createObjectURL(blob);
        
        await chrome.downloads.download({
          url: url,
          filename: 'uofg-schedule.ics',
          saveAs: true
        });
        
        if (status) {
          status.textContent = 'ICS file downloaded!';
          setTimeout(() => status.textContent = '', 2000);
        }
      } catch (error) {
        if (status) status.textContent = 'Error: ' + error.message;
      }
    });
  }
});