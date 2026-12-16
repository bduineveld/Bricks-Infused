///////////////////////////////// DEBUG-FLAG //////////////////////////////////////////////////////////////
// Bricks Infused content scripts loggen verbose tijdens development. Zet deze
// flag op `true` om alle console.log-output weer aan te zetten; `false` (default)
// stilt enkel console.log — console.warn en console.error blijven actief zodat
// echte fouten in de DevTools zichtbaar blijven. Werkt scoped in de isolated
// world van deze content script en raakt de pagina zelf niet.
const BRICKS_DEBUG = false;
if (!BRICKS_DEBUG && typeof console !== 'undefined') {
    console.log = function () { /* no-op (BRICKS_DEBUG=false) */ };
}

///////////////////////////////// GLOBAL OPTIONS CACHE //////////////////////////////////////////////////////////////
let globalOptions = null;
let optionsLoaded = false;
let optionsTimestamp = null;

// Instellingen delen via Bricks-account UISettings.Vars.BricksInfused
// (zelfde store als AppSettings/Widgets). Taken-omschrijving is te kort
// (lijst/preview knipt de JSON af). Oude taak blijft leesbaar bij import.

const SETTINGS_TAAK_NAAM = 'Bricks Infused Instellingen';
const SETTINGS_UI_VAR = 'BricksInfused';

function settings_sendStorageResponse(key, payload) {
  chrome.storage.local.set({ [key]: payload });
}

async function settings_requireBridge() {
  if (!window.bricksBridge) throw new Error('Bricks-bridge niet beschikbaar. Open een Bricks-pagina en herlaad.');
  if (typeof window.bricksBridge.waitUntilReady === 'function') {
    await window.bricksBridge.waitUntilReady(8000);
  }
}

async function settings_getMedewerkerId() {
  const me = await window.bricksBridge.whoAmI();
  const id = parseInt(me && (me.MedewerkerId || me.Id), 10);
  if (!(id > 0)) throw new Error('Kon huidige medewerker niet bepalen');
  return id;
}

function settings_taakList(res) {
  if (!res) return [];
  if (Array.isArray(res.ReturnValue)) return res.ReturnValue;
  if (Array.isArray(res)) return res;
  return [];
}

async function settings_findExistingTaak(medewerkerId) {
  const filters = [['Afgehandeld'], ['Open', 'Bezig']];
  for (const statusFilter of filters) {
    const res = await window.bricksBridge.takenGetByMedewerkerAndRol({
      medewerkerId,
      rol: 'ToegewezenAan',
      inclGroep: true,
      statusFilter,
      inclGesloten: true
    });
    const hit = settings_taakList(res).find((t) => (t.Naam || '').trim() === SETTINGS_TAAK_NAAM);
    if (hit && hit.Id > 0) {
      try {
        const full = await window.bricksBridge.takenGet(hit.Id);
        return (full && full.ReturnValue) || hit;
      } catch (e) {
        return hit;
      }
    }
  }
  return null;
}

function settings_stringify(settings) {
  return JSON.stringify(settings);
}

function settings_parseJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}

function settings_uiData(res) {
  return (res && res.ReturnValue) || res || null;
}

async function settings_readFromUISettings() {
  const res = await window.bricksBridge.getUISettings();
  const data = settings_uiData(res);
  const raw = data && data.Vars && data.Vars[SETTINGS_UI_VAR];
  return settings_parseJson(raw);
}

async function settings_writeToUISettings(settings) {
  const res = await window.bricksBridge.getUISettings();
  const data = settings_uiData(res);
  if (!data || typeof data !== 'object') {
    throw new Error('Kon account-instellingen niet ophalen');
  }
  data.Vars = data.Vars && typeof data.Vars === 'object' ? data.Vars : {};
  const json = settings_stringify(settings || {});
  data.Vars[SETTINGS_UI_VAR] = json;
  await window.bricksBridge.setUISettings(data);
  const verify = await settings_readFromUISettings();
  if (!verify || Object.keys(verify).length < Object.keys(settings || {}).length) {
    throw new Error('Instellingen werden niet volledig opgeslagen in het account');
  }
}

async function settings_readFromTaakFallback() {
  const medewerkerId = await settings_getMedewerkerId();
  const taak = await settings_findExistingTaak(medewerkerId);
  if (!taak) return null;
  return settings_parseJson(taak.Omschrijving);
}

async function exportSettingsToBricks(settings, requestId) {
  try {
    await settings_requireBridge();
    await settings_writeToUISettings(settings || {});
    settings_sendStorageResponse('exportSettingsResponse', {
      requestId,
      success: true,
      handled: true
    });
  } catch (err) {
    console.warn('Settings-export via UISettings mislukt:', err);
    settings_sendStorageResponse('exportSettingsResponse', {
      requestId,
      success: false,
      handled: true,
      error: (err && err.message) || String(err)
    });
  }
}

async function importSettingsFromBricks(requestId) {
  try {
    await settings_requireBridge();
    let parsed = null;
    try {
      parsed = await settings_readFromUISettings();
    } catch (e) {
      console.warn('Settings-import UISettings mislukt, taak-fallback:', e);
    }
    if (!parsed) {
      parsed = await settings_readFromTaakFallback();
    }
    settings_sendStorageResponse('importSettingsResponse', {
      requestId,
      success: true,
      handled: true,
      settings: parsed
    });
  } catch (err) {
    console.warn('Settings-import mislukt:', err);
    settings_sendStorageResponse('importSettingsResponse', {
      requestId,
      success: false,
      handled: true,
      error: (err && err.message) || String(err)
    });
  }
}

let lastExportCheck = 0;
let lastImportCheck = 0;
setInterval(() => {
  chrome.storage.local.get('exportSettingsRequest', (data) => {
    if (!data.exportSettingsRequest) return;
    const request = data.exportSettingsRequest;
    if (window.location.hostname !== 'brickshuisarts.nl'
        || Date.now() - request.timestamp > 2000
        || request.timestamp <= lastExportCheck) {
      return;
    }
    lastExportCheck = request.timestamp;
    chrome.storage.local.remove('exportSettingsRequest');
    exportSettingsToBricks(request.settings, request.requestId);
  });

  chrome.storage.local.get('importSettingsRequest', (data) => {
    if (!data.importSettingsRequest) return;
    const request = data.importSettingsRequest;
    if (window.location.hostname !== 'brickshuisarts.nl'
        || Date.now() - request.timestamp > 2000
        || request.timestamp < lastImportCheck) {
      return;
    }
    lastImportCheck = request.timestamp;
    chrome.storage.local.remove('importSettingsRequest');
    importSettingsFromBricks(request.requestId);
  });
}, 400);

// Functie om klantnummer te detecteren en op te slaan
function detectAndSaveKlantnummer() {
    chrome.storage.sync.get(['klantnummer'], (result) => {
        if (!result.klantnummer) {
            // Probeer klantnummer te detecteren uit URL
            const url = window.location.href;
            const match = url.match(/https:\/\/brickshuisarts\.nl\/(\d+)(?:\/.*)?$/);
            if (match && match[1]) {
                const klantnummer = match[1];
                console.log('Klantnummer gedetecteerd:', klantnummer);
                chrome.storage.sync.set({ klantnummer }, () => {
                    console.log('Klantnummer opgeslagen:', klantnummer);
                });
            }
        }
    });
}

function loadGlobalOptions(callback) {
    // Check if options are cached and less than 10 seconds old
    if (optionsLoaded && globalOptions && optionsTimestamp) {
        const age = Date.now() - optionsTimestamp;
        if (age < 10000) { // 10 seconds
            callback(globalOptions);
            return;
        }
        optionsLoaded = false;
        globalOptions = null;
        optionsTimestamp = null;
    }
    // Altijd standaardwaarden + opgeslagen waarden. Zonder samenvoegen telde een nieuwe optie die
    // standaard aan staat maar nooit is opgeslagen als "uit" zodra er iets anders (bv. klantnummer)
    // in de opslag stond — terwijl de optiepagina hem als "aan" toonde.
    chrome.runtime.sendMessage({ type: 'getDefaults' }, (resp) => {
        const defaults = (resp && resp.defaultOptions) || {};
        const klaar = (data) => {
            globalOptions = Object.assign({}, defaults, data || {});
            optionsTimestamp = Date.now();
            optionsLoaded = true;
            callback(globalOptions);
        };
        if (chrome && chrome.storage && chrome.storage.sync) chrome.storage.sync.get(null, klaar);
        else klaar({});
    });
}

///////////////////////////////// COMMUNICATIE KNOPPEN TOEVOEGEN //////////////////////////////////////////////////////////////
function communicatie_getOptionsFromStorage(cb) {
    console.log("communicatie_getOptionsFromStorage called");
    loadGlobalOptions(function(options) {
        console.log("Global options received:", options);
        cb({
            communicatieKnoppen: options.communicatieKnoppen !== false,
            btnLabels: options.btnLabels || []
        });
    });
}

function communicatie_add_contact_button(type) {
    console.log("communicatie_add_contact_button called");
    
    // Controleer eerst of er al knoppen bestaan
    const existingButtons = document.querySelector('.contact-buttons');
    if (existingButtons) {
        console.log("Contact buttons already exist, skipping add_contact_button");
        return;
    }
    
    communicatie_getOptionsFromStorage(function(opts) {
        console.log("Options received in add_contact_button:", opts);
        if (!opts.communicatieKnoppen) {
            console.log("Communicatie knoppen disabled, returning");
            return;
        }
        console.log("Communicatie knoppen enabled, proceeding");
        const labelDiv = document.querySelector('.koppelinfo-header .koppelinfo-contact .font-semibold');
        console.log("labelDiv found:", !!labelDiv);
        console.log("labelDiv element:", labelDiv);
        
        if (labelDiv) {
            const btnLabels = opts.btnLabels;
            console.log("btnLabels to use:", btnLabels);
            const btnContainer = document.createElement('div');
            btnContainer.className = 'contact-buttons';
            btnContainer.style.display = 'inline-flex';
            btnContainer.style.gap = '4px';
            btnLabels.forEach(btn => {
                const button = document.createElement('button');
                button.textContent = btn.label;
                button.style.borderRadius = '12px';
                button.style.padding = '2px 10px';
                button.style.border = '1px solid #ccc';
                button.style.background = '#f5f5f5';
                button.style.cursor = 'pointer';
                button.style.fontSize = '0.9em';
                button.addEventListener('click', () => communicatie_changeContact(btn.value));
                btnContainer.appendChild(button);
            });
			// Voeg tekst-links toe: Instellingen en Vernieuwen (geen button-look)
			const settingsLink = document.createElement('span');
			settingsLink.title = 'Instellingen';
			settingsLink.textContent = '⚙️';
			settingsLink.style.cursor = 'pointer';
			settingsLink.style.textDecoration = 'none';
			settingsLink.style.color = '#0077cc';
			settingsLink.style.fontSize = '1.2em';
			settingsLink.style.marginTop = '2px';   
			settingsLink.addEventListener('click', () => communicatie_openOptions());
			btnContainer.appendChild(settingsLink);

			const refreshLink = document.createElement('span');
			refreshLink.title = 'Vernieuwen';
			refreshLink.textContent = '🔄';
			refreshLink.style.cursor = 'pointer';
			refreshLink.style.textDecoration = 'none';
			refreshLink.style.color = '#0077cc';
			refreshLink.style.fontSize = '1.2em';
			refreshLink.style.marginTop = '2px';   
			refreshLink.addEventListener('click', () => communicatie_refreshButtons());
			btnContainer.appendChild(refreshLink);
            console.log("Adding contact buttons to DOM");
            labelDiv.parentNode.insertBefore(btnContainer, labelDiv.nextSibling);
            console.log("Contact buttons added successfully");
        } else {
            console.log("Not adding buttons - labelDiv:", !!labelDiv, "existingButtons:", !!existingButtons);
        }
        
    });
}

// Open de extensie-optiespagina
function communicatie_openOptions() {
	try {
		chrome.runtime.sendMessage({ type: 'openOptionsPage', focusTarget: 'communicatie' });
	} catch (e) {
		console.error('Kon opties niet openen:', e);
	}
}

// Vernieuw de communicatie-knoppen en laad opties opnieuw
function communicatie_refreshButtons() {
	try {
		// Reset cache zodat opties opnieuw worden ingelezen
		optionsLoaded = false;
		globalOptions = null;
		optionsTimestamp = null;
		// Verwijder bestaande knoppen
		const existing = document.querySelector('.contact-buttons');
		if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
		// Voeg opnieuw toe
		communicatie_add_contact_button();
		console.log('Communicatie-knoppen vernieuwd');
	} catch (e) {
		console.error('Fout bij vernieuwen communicatie-knoppen:', e);
	}
}

function communicatie_changeContact(value) {
    console.log("Contact wijzigen naar:", value);
    const searchBtn = document.querySelector('.koppelinfo-header .koppelinfo-contact .picker-icon span.fa-search');
    if (!searchBtn) return false;
    searchBtn.click();
    setTimeout(() => {
        const input = document.querySelector('.area-zoekcontact .simpleinput.bordered input');
        if (!input) return false;
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        function trySelectFirstItem(retries = 10) {
            const firstItem = document.querySelector('.item-list .item');
            if (firstItem) {
                firstItem.click();
                function tryClickSelecteer(retries = 10) {
                    const footer = document.querySelector('.modal-footer .footer-buttons .right');
                    if (!footer) return false;
                    const buttons = Array.from(footer.querySelectorAll('button'));
                    const selecteerBtn = buttons.find(btn => btn.textContent.trim() === "Selecteer");
                    if (selecteerBtn && !selecteerBtn.disabled) {
                        selecteerBtn.click();
                    } else if (retries > 0) {
                        setTimeout(() => tryClickSelecteer(retries - 1), 100);
                    }
                }
                setTimeout(() => tryClickSelecteer(), 100);
            } else if (retries > 0) {
                setTimeout(() => trySelectFirstItem(retries - 1), 100);
            }
        }
        trySelectFirstItem();
    }, 100);
}

function communicatie_checkForKoppelinfoHeader() {
    //console.log("communicatie_checkForKoppelinfoHeader called");
    
    // Controleer eerst of de header bestaat
    const header = document.querySelector('.koppelinfo-header');
    //console.log("Header found:", !!header);
    
    if (!header) {
        return;
    }
    
    // Controleer of er al knoppen bestaan
    const existingButtons = document.querySelector('.contact-buttons');
    if (existingButtons) {
        //console.log("Contact buttons already exist, skipping");
        return;
    }
    
    // Alleen als de header bestaat en er geen knoppen zijn, haal dan de opties op
    console.log("Header found and no buttons exist, checking options");
    communicatie_getOptionsFromStorage(function(opts) {
        console.log("Options received in checkForKoppelinfoHeader:", opts);
        if (!opts.communicatieKnoppen) {
            console.log("Communicatie knoppen disabled in checkForKoppelinfoHeader, returning");
            return;
        }
        console.log("Communicatie knoppen enabled, adding contact button");
        communicatie_add_contact_button();
    });
}

const communicatie_koppelInfoObserver = new MutationObserver(() => {
    communicatie_checkForKoppelinfoHeader();
});
communicatie_koppelInfoObserver.observe(document.body, { childList: true, subtree: true });
communicatie_checkForKoppelinfoHeader();

//-------------------------------- maak favorieten knop ------------------------------------------------------------

function favorieten_addButton() {
    const modalContent = document.querySelector('.modal-dialog .zoek-contact-content');
    if (!modalContent) return;
    
    const footerRight = document.querySelector('.modal-dialog .footer-buttons .right');
    if (!footerRight || footerRight.querySelector('.btn-favoriet')) return;
    
    const selecteerBtn = Array.from(footerRight.querySelectorAll('button')).find(btn => 
        btn.textContent.includes('Selecteer')
    );
    if (!selecteerBtn) return;
    
    const favorietBtn = document.createElement('button');
    favorietBtn.className = 'btn btn-modal btn-secondary btn-favoriet';
    favorietBtn.setAttribute('data-focus', 'false');
    favorietBtn.id = 'bricks-infused-favorieten-btn';
    favorietBtn.innerHTML = '<span class="">⭐ Snelkoppeling</span>';
    favorietBtn.addEventListener('click', favorieten_addToFavorites);
    
    // Voeg toe vóór de Selecteer knop
    footerRight.insertBefore(favorietBtn, selecteerBtn);
    
    // Voeg tekstveld en OK knop toe op nieuwe regel (verborgen)
    const inputContainer = document.createElement('div');
    inputContainer.style.display = 'none'; // Verborgen standaard
    inputContainer.style.alignItems = 'center';
    inputContainer.style.justifyContent = 'flex-end';
    inputContainer.style.marginTop = '8px';
    inputContainer.style.paddingBottom = '20px';
    inputContainer.style.paddingRight = '20px';
    inputContainer.style.gap = '8px';
    inputContainer.id = 'bricks-infused-input-container';
    
    const naamInput = document.createElement('input');
    naamInput.type = 'text';
    naamInput.placeholder = 'Korte naam snelkoppeling';
    naamInput.style.padding = '4px 8px';
    naamInput.style.border = '1px solid #ccc';
    naamInput.style.borderRadius = '4px';
    naamInput.style.fontSize = '14px';
    naamInput.id = 'bricks-infused-naam-input';
    
    const okBtn = document.createElement('button');
    okBtn.className = 'btn btn-modal btn-secondary';
    okBtn.innerHTML = '💾 Opslaan';
    okBtn.id = 'bricks-infused-ok-btn';
    okBtn.addEventListener('click', () => {
        const korteNaam = naamInput.value.trim();
        const contactName = getContactName();
        
        if (korteNaam && contactName) {
            // Voeg toe aan btnLabels
            chrome.storage.sync.get(['btnLabels'], (result) => {
                const btnLabels = result.btnLabels || [];
                
                // Voeg nieuwe snelkoppeling toe
                btnLabels.push({
                    label: korteNaam,
                    value: contactName
                });
                
                // Sla op
                chrome.storage.sync.set({ btnLabels }, () => {
                    console.log('Snelkoppeling opgeslagen:', { label: korteNaam, value: contactName });
                    
                    // Verander snelkoppeling knop naar disabled met vinkje
                    const favorietBtn = document.getElementById('bricks-infused-favorieten-btn');
                    if (favorietBtn) {
                        favorietBtn.disabled = true;
                        favorietBtn.innerHTML = '<span class="">✅ Snelkoppeling</span>';
                    }
                    
                    // Verberg input velden
                    const inputContainer = document.getElementById('bricks-infused-input-container');
                    if (inputContainer) {
                        inputContainer.style.display = 'none';
                    }
                    
                    // Update de communicatie knoppen
                    communicatie_refreshButtons();
                });
            });
        } else if (!korteNaam) {
            alert('Voer een korte naam in');
        } else if (!contactName) {
            alert('Geen contact geselecteerd');
        }
    });
    
    inputContainer.appendChild(naamInput);
    inputContainer.appendChild(okBtn);
    
    // Voeg toe na de footer-buttons div (op nieuwe regel)
    const footerButtons = document.querySelector('.modal-dialog .footer-buttons');
    if (footerButtons && footerButtons.parentNode) {
        footerButtons.parentNode.insertBefore(inputContainer, footerButtons.nextSibling);
    }
}

// Helper functie om contact naam op te halen
function getContactName() {
    const naamLabel = Array.from(document.querySelectorAll('.modal-dialog .area-contactgegevens .form-textbox label div'))
        .find(div => div.textContent.trim() === 'Naam');
    
    if (!naamLabel) {
        console.log('Geen naam label gevonden');
        return null;
    }
    
    const labelFor = naamLabel.parentElement.getAttribute('for');
    if (!labelFor) {
        console.log('Geen for attribuut gevonden');
        return null;
    }
    
    const naamInput = document.getElementById(labelFor);
    if (!naamInput) {
        console.log('Geen input gevonden');
        return null;
    }
    
    const contactName = naamInput.value.trim();
    if (!contactName) {
        console.log('Geen contact naam gevonden');
        return null;
    }
    
    return contactName;
}

function favorieten_addToFavorites() {
    // Toggle zichtbaarheid van input velden
    const inputContainer = document.getElementById('bricks-infused-input-container');
    if (inputContainer) {
        const isVisible = inputContainer.style.display !== 'none';
        inputContainer.style.display = isVisible ? 'none' : 'flex';
        
        // Als we de velden tonen, controleer of er een contact naam is
        if (!isVisible) {
            const contactName = getContactName();
            if (contactName) {
                // Sla contact naam op in data attribuut voor later gebruik
                inputContainer.setAttribute('data-contact-name', contactName);
                // Leeg het input veld en focus erop
                const bricksInput = document.getElementById('bricks-infused-naam-input');
                if (bricksInput) {
                    bricksInput.value = '';
                    // Focus op het input veld na een korte delay om ervoor te zorgen dat het zichtbaar is
                    setTimeout(() => {
                        bricksInput.focus();
                    }, 100);
                }
            } else {
                // Geen contact naam gevonden, verberg velden weer
                inputContainer.style.display = 'none';
            }
        }
    }
}

// Observer voor favorieten knop
const favorieten_observer = new MutationObserver(() => {
    favorieten_addButton();
});
favorieten_observer.observe(document.body, { childList: true, subtree: true }); 


///////////////////////////////// BRIEF EXPORT ALS PDF //////////////////////////////////////////////////////////////

function redactBsnInText(text) {
    if (!text) return text;
    return String(text)
        // Label + waarde (zelfde regel of gesplitst over whitespace/newlines)
        .replace(/BSN\s*:?\s*\d{9}/gi, 'BSN: *********')
        .replace(/\b\d{4}\.\d{2}\.\d{3}\b/g, '****.**.***')
        // Uit voorzorg: losse 9-cijferige getallen (BSN-lengte); header zet label/waarde vaak apart
        .replace(/\b\d{9}\b/g, '*********');
}

/** Header-velden: label "BSN" en cijfers staan in aparte cellen. */
function redactBsnField(label, value) {
    const lab = (label || '').trim();
    let val = value == null ? '' : String(value);
    if (/^BSN:?$/i.test(lab)) {
        val = val
            .replace(/\b\d{4}\.\d{2}\.\d{3}\b/g, '****.**.***')
            .replace(/\b\d{9}\b/g, '*********');
        return { label: lab, value: val };
    }
    return { label: redactBsnInText(lab), value: redactBsnInText(val) };
}

function findBriefExportAnchor(modalFooter) {
    const rightDiv = modalFooter.querySelector('.right') || modalFooter;
    const buttons = rightDiv.querySelectorAll('button');
    let anchorBtn = null;
    buttons.forEach((btn) => {
        if (btn.classList.contains('btn-pdf-export') || btn.classList.contains('btn-pdf-export-caret')) return;
        const label = (btn.querySelector('span')?.textContent || btn.textContent || '').trim().toLowerCase();
        if (label === 'export' || label === 'exporteren' || label === 'exporteer') {
            anchorBtn = btn;
        }
    });
    if (!anchorBtn) {
        buttons.forEach((btn) => {
            if (btn.classList.contains('btn-pdf-export') || btn.classList.contains('btn-pdf-export-caret')) return;
            const label = (btn.querySelector('span')?.textContent || btn.textContent || '').trim().toLowerCase();
            if (label === 'afdrukken' || label === 'print') anchorBtn = btn;
        });
    }
    return { rightDiv, anchorBtn };
}

function closePdfExportMenu() {
    document.querySelectorAll('.bricks-infused-pdf-export-menu').forEach((el) => el.remove());
    document.removeEventListener('click', pdfExportMenuOutsideClick, true);
    document.removeEventListener('keydown', pdfExportMenuEscape, true);
}

function pdfExportMenuOutsideClick(ev) {
    const menu = document.querySelector('.bricks-infused-pdf-export-menu');
    const caret = document.querySelector('.btn-pdf-export-caret');
    if (!menu) return;
    if (menu.contains(ev.target) || (caret && caret.contains(ev.target))) return;
    closePdfExportMenu();
}

function pdfExportMenuEscape(ev) {
    if (ev.key === 'Escape') closePdfExportMenu();
}

function runBriefPdfExport(modalDialog, berichtdetails, options) {
    const opts = options || {};
    const berichtContainer = modalDialog.querySelector('.berichtsoort-med-container')
        || document.querySelector('.berichtsoort-med-container');

    const finish = (target) => {
        exportBerichtAsPdf(target, { redactBsn: !!opts.redactBsn });
    };

    if (!berichtContainer) {
        finish(berichtdetails);
        return;
    }

    const headerContainer = berichtContainer.querySelector('.berichtsoort-med-kop-container');
    if (headerContainer) {
        finish(berichtContainer);
        return;
    }

    const chevronDown = modalDialog.querySelector('.berichtsoort-med-smallkop-container .fa-chevron-down')
        || document.querySelector('.berichtsoort-med-smallkop-container .fa-chevron-down');
    if (!chevronDown) {
        finish(berichtContainer);
        return;
    }

    chevronDown.click();
    let exportExecuted = false;
    let checkContainer = null;
    let timeoutId = null;

    timeoutId = setTimeout(() => {
        if (!exportExecuted) {
            exportExecuted = true;
            if (checkContainer) clearInterval(checkContainer);
            finish(berichtContainer);
        }
    }, 2000);

    checkContainer = setInterval(() => {
        const newHeaderContainer = berichtContainer.querySelector('.berichtsoort-med-kop-container');
        if (newHeaderContainer && !exportExecuted) {
            exportExecuted = true;
            clearInterval(checkContainer);
            if (timeoutId) clearTimeout(timeoutId);
            finish(berichtContainer);
        }
    }, 100);
}

function openPdfExportMenu(caretBtn, modalDialog, berichtdetails, exportAnchorBtn) {
    closePdfExportMenu();

    const menu = document.createElement('div');
    menu.className = 'bricks-infused-pdf-export-menu';
    menu.style.cssText = [
        'position:absolute',
        'z-index:10000',
        'min-width:160px',
        'background:#fff',
        'border:1px solid #cbd5e0',
        'border-radius:4px',
        'box-shadow:0 4px 12px rgba(0,0,0,0.12)',
        'padding:4px 0',
        'font-size:13px'
    ].join(';');

    const items = [
        { id: 'export', label: 'Export' },
        { id: 'pdf', label: 'PDF' },
        { id: 'pdf-no-bsn', label: 'PDF zonder BSN' }
    ];

    items.forEach((item) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.textContent = item.label;
        row.style.cssText = [
            'display:block',
            'width:100%',
            'text-align:left',
            'padding:6px 12px',
            'border:0',
            'background:transparent',
            'cursor:pointer'
        ].join(';');
        row.addEventListener('mouseenter', () => { row.style.background = '#edf2f7'; });
        row.addEventListener('mouseleave', () => { row.style.background = 'transparent'; });
        row.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            closePdfExportMenu();
            if (item.id === 'export') {
                if (exportAnchorBtn) exportAnchorBtn.click();
                return;
            }
            if (caretBtn.dataset.exporting === 'true') return;
            caretBtn.dataset.exporting = 'true';
            try {
                runBriefPdfExport(modalDialog, berichtdetails, {
                    redactBsn: item.id === 'pdf-no-bsn'
                });
            } finally {
                setTimeout(() => { caretBtn.dataset.exporting = 'false'; }, 500);
            }
        });
        menu.appendChild(row);
    });

    document.body.appendChild(menu);
    const rect = caretBtn.getBoundingClientRect();
    menu.style.left = Math.max(8, rect.right - menu.offsetWidth) + 'px';
    menu.style.top = (rect.bottom + 4) + 'px';

    setTimeout(() => {
        document.addEventListener('click', pdfExportMenuOutsideClick, true);
        document.addEventListener('keydown', pdfExportMenuEscape, true);
    }, 0);
}

function addPdfExportButton() {
    //te doen:
    //- tabellen zoals bij labwaarden maken
    //- tiff afbeeldingen samenvoegen als pdf

    const modalDialog = document.querySelector('.modal-dialog.nopadding')
        || document.querySelector('.modal-dialog .toon-bericht-container')?.closest('.modal-dialog');
    if (!modalDialog) return;

    loadGlobalOptions(function (options) {
        if (!options.pdfExport) {
            console.log('PDF export disabled, skipping');
            return;
        }

        const toonBerichtContainer = modalDialog.querySelector('.toon-bericht-container');
        const berichtdetails = modalDialog.querySelector('.berichtsoort-med-container .bericht-html')
            || document.querySelector('.berichtsoort-med-container .bericht-html')
            || modalDialog.querySelector('.bericht-html');
        const modalFooter = modalDialog.querySelector('.modal-footer');

        if (!toonBerichtContainer || !modalFooter) return;
        // Bericht-body kan iets later laden dan de modal shell
        if (!berichtdetails) {
            console.log('PDF export: bericht-html nog niet aanwezig, later opnieuw');
            return;
        }

        // Oude losse PDF-knop opruimen
        modalFooter.querySelectorAll('.btn-pdf-export').forEach((el) => el.remove());
        if (modalFooter.querySelector('.btn-pdf-export-caret')) return;

        const { rightDiv, anchorBtn } = findBriefExportAnchor(modalFooter);
        if (!anchorBtn) {
            console.log('PDF export: Export-knop niet gevonden');
            return;
        }

        const caretBtn = document.createElement('button');
        caretBtn.type = 'button';
        caretBtn.className = 'btn btn-modal btn-secondary-light btn-pdf-export-caret';
        caretBtn.setAttribute('data-icon', '');
        caretBtn.setAttribute('data-focus', 'false');
        caretBtn.title = 'Export-opties (Bricks Infused)';
        caretBtn.style.cssText = 'min-width:28px;padding-left:6px;padding-right:6px;margin-left:2px;';
        caretBtn.innerHTML = '<span class="fas fa-caret-down" aria-hidden="true"></span>';

        caretBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const existing = document.querySelector('.bricks-infused-pdf-export-menu');
            if (existing) {
                closePdfExportMenu();
                return;
            }
            openPdfExportMenu(caretBtn, modalDialog, berichtdetails, anchorBtn);
        });

        if (anchorBtn.parentNode) {
            anchorBtn.parentNode.insertBefore(caretBtn, anchorBtn.nextSibling);
        } else {
            rightDiv.appendChild(caretBtn);
        }

        console.log('PDF export-dropdown toegevoegd naast Export');
    });
}

// "2015-04-19 Cardioloog": datum van de brief (kop, anders eerste datum in de tekst) en specialisme
// (kop, anders functie uit de ondertekening of specialisme uit de brief via de postverwerking).
// Soort zorgverlener uit de naam van de organisatie, voor afzenders zonder afdeling of specialisme.
const PDF_ORGANISATIE_SOORT = [
    [/fysiotherap/i, 'Fysiotherapeut'],
    [/oefentherap/i, 'Oefentherapeut'],
    [/ergotherap/i, 'Ergotherapeut'],
    [/logopedi/i, 'Logopedist'],
    [/di[eë]tist/i, 'Diëtist'],
    [/podo|podotherap/i, 'Podotherapeut'],
    [/psycholo/i, 'Psycholoog'],
    [/\bggz\b/i, 'GGZ'],
    [/apotheek/i, 'Apotheek'],
    [/huisartsenpost|\bhap\b/i, 'Huisartsenpost'],
    [/verloskund/i, 'Verloskundige'],
    [/thuiszorg|wijkverpleging/i, 'Thuiszorg'],
    [/laboratori|\bsalt\b|\bstar\b/i, 'Laboratorium'],
    [/jeugdgezondheid|\bjgz\b|consultatiebureau/i, 'JGZ'],
];

function pdf_bestandsnaam(berichtContainer, kopDatum, kopSpecialisme, kopOrganisatie) {
    const html = berichtContainer && berichtContainer.querySelector ? berichtContainer.querySelector('.bericht-html') : null;
    const tekst = (html && html.innerText) || (berichtContainer && berichtContainer.innerText) || '';
    const datumUit = (t) => {
        const m = String(t || '').match(/(\d{1,2})[-./](\d{1,2})[-./](\d{4})/);
        return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
    };
    const datum = datumUit(kopDatum) || datumUit(tekst) || new Date().toISOString().slice(0, 10);
    let spec = String(kopSpecialisme || '').trim();
    if (!spec && kopOrganisatie) {
        const soort = PDF_ORGANISATIE_SOORT.find(([re]) => re.test(kopOrganisatie));
        if (soort) spec = soort[1];
    }
    if (!spec && typeof pv_regels === 'function') {
        try {
            const regels = pv_regels(tekst);
            const afz = typeof pv_afzenderUitTekst === 'function' ? pv_afzenderUitTekst(regels) : null;
            spec = (afz && afz.functie) || (typeof pv_specialisme === 'function' ? pv_specialisme(regels) : '') || '';
        } catch (e) { /* geen specialisme */ }
    }
    spec = spec.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
    if (spec) spec = spec.charAt(0).toUpperCase() + spec.slice(1);
    return spec ? `${datum} ${spec}` : `${datum} brief`;
}

function exportBerichtAsPdf(berichtContainer, options) {
    const opts = options || {};
    const maybeRedact = (t) => (opts.redactBsn ? redactBsnInText(t) : t);

    try {
        // Maak nieuw PDF document
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF();
        
        // Pagina afmetingen
        const pageHeight = doc.internal.pageSize.height;
        const pageWidth = doc.internal.pageSize.width;
        const marginTop = 20;
        const marginBottom = 20;
        const marginLeft = 20;
        const marginRight = 20;
        const lineHeight = 5.5; // Kleinere line height voor brief tekst (9pt font)
        const headerLineHeight = 4.5; // Kleinere afstand tussen regels in header
        
        let currentY = marginTop;
        // Voor de bestandsnaam: datum en specialisme uit de kop van het bericht.
        let kopDatum = '';
        let kopSpecialisme = '';
        let kopOrganisatie = '';
        
        // Haal de header tabel op (berichtsoort-med-kop-container)
        const headerContainer = berichtContainer.querySelector
            ? berichtContainer.querySelector('.berichtsoort-med-kop-container')
            : null;
        if (headerContainer) {
            const headerColumns = headerContainer.querySelectorAll('.berichtsoort-med-kop');
            
            if (headerColumns.length > 0) {
                // Bepaal kolombreedtes (6 kolommen: 3 secties met elk label + waarde)
                const sectionWidth = (pageWidth - marginLeft - marginRight) / 3;
                const labelWidth = sectionWidth * 0.35; // Label is 35% van sectie
                const valueWidth = sectionWidth * 0.65; // Waarde is 65% van sectie
                
                // Tekst voor elke kolom verzamelen
                const columnData = [];
                headerColumns.forEach((col) => {
                    const title = maybeRedact(col.querySelector('.title')?.textContent?.trim() || '');
                    const data = [];
                    
                    // Verzamel alle label-waarde paren
                    const col1s = col.querySelectorAll('.col1');
                    col1s.forEach((col1) => {
                        const label = maybeRedact(col1.textContent?.trim() || '');
                        const nextSibling = col1.nextElementSibling;
                        if (nextSibling && !nextSibling.classList.contains('col1')) {
                            let value = '';
                            // Als het een flex-col is, combineer de regels
                            if (nextSibling.classList.contains('flex') && nextSibling.classList.contains('flex-col')) {
                                const divs = nextSibling.querySelectorAll('div');
                                value = Array.from(divs).map(d => d.textContent?.trim()).filter(t => t).join('\n');
                            } else {
                                value = nextSibling.textContent?.trim() || '';
                            }
                            value = maybeRedact(value);
                            if (label && value) {
                                data.push({ label, value });
                                // Alleen de berichtdatum ("Datum" onder Overig), niet de geboortedatum van de patiënt.
                                const patientKolom = /pati[eë]nt/i.test(title);
                                if (!kopDatum && !patientKolom && /^datum$/i.test(label)) kopDatum = value;
                                if (!kopSpecialisme && !patientKolom && /specialisme|specialist|afdeling/i.test(label)) kopSpecialisme = value.split('\n')[0];
                                if (!kopOrganisatie && !patientKolom && /^organisatie$/i.test(label)) kopOrganisatie = value.split('\n')[0];
                            }
                        }
                    });
                    
                    columnData.push({ title, data });
                });
                
                // Voeg header tabel toe aan PDF
                doc.setFontSize(11);
                doc.setFont(undefined, 'bold');
                
                // Teken kolomtitels in lichtgrijs
                columnData.forEach((col, colIndex) => {
                    const x = marginLeft + (colIndex * sectionWidth);
                    // Lichtgrijs: RGB(160, 174, 192) of hex #a0aec0
                    doc.setTextColor(160, 174, 192);
                    doc.text(col.title, x, currentY);
                });
                
                // Reset tekstkleur naar zwart
                doc.setTextColor(0, 0, 0);
                
                currentY += headerLineHeight * 1.5;
                doc.setFont(undefined, 'normal');
                doc.setFontSize(8); // Kleinere tekst voor de rest van de header
                
                // Render elke sectie onafhankelijk
                const sectionYPositions = [];
                columnData.forEach((col, colIndex) => {
                    const sectionX = marginLeft + (colIndex * sectionWidth);
                    const labelX = sectionX;
                    const valueX = sectionX + labelWidth + 2; // Kleine ruimte tussen label en waarde
                    let sectionY = currentY;
                    
                    col.data.forEach((item) => {
                        // Controleer of nieuwe pagina nodig is
                        if (sectionY + (headerLineHeight * 2) > pageHeight - marginBottom) {
                            doc.addPage();
                            sectionY = marginTop + headerLineHeight * 1.5;
                            // Teken kolomtitel opnieuw op nieuwe pagina
                            doc.setFontSize(11);
                            doc.setFont(undefined, 'bold');
                            doc.setTextColor(160, 174, 192);
                            doc.text(col.title, sectionX, marginTop);
                            doc.setTextColor(0, 0, 0);
                            doc.setFont(undefined, 'normal');
                            doc.setFontSize(8);
                        }
                        
                        // Label naast waarde (niet eronder)
                        doc.setFont(undefined, 'bold');
                        const labelText = item.label + ':';
                        doc.text(labelText, labelX, sectionY);
                        
                        // Waarde naast label
                        doc.setFont(undefined, 'normal');
                        const valueLines = doc.splitTextToSize(item.value, valueWidth - 4);
                        doc.text(valueLines, valueX, sectionY);
                        
                        // Bereken hoogte voor deze regel (label hoogte of waarde hoogte, wat groter is)
                        const labelHeight = headerLineHeight;
                        const valueHeight = valueLines.length * headerLineHeight;
                        sectionY += Math.max(labelHeight, valueHeight) + 0.5; // Kleinere ruimte tussen items
                    });
                    
                    sectionYPositions.push(sectionY);
                });
                
                // Bepaal de hoogste Y positie voor de volgende sectie
                currentY = Math.max(...sectionYPositions);
                currentY -= 0.5*headerLineHeight; // Minder ruimte na header tabel (lijn hoger)
                
                // Teken lichtgrijze horizontale balk onder de header
                doc.setDrawColor(160, 174, 192); // Zelfde kleur als kopjes
                doc.setLineWidth(0.25); // Helft dunner (was 0.5)
                doc.line(marginLeft, currentY, pageWidth - marginRight, currentY);
                currentY += headerLineHeight*1.5; // Ruimte na de lijn
                
                doc.setFontSize(9); // Brief tekst nog een punt kleiner (was 10, nu 9)
                doc.setTextColor(0, 0, 0); // Zorg dat tekstkleur weer zwart is
            }
        }
        
        // Haal de bericht-html op
        const berichtHtml = berichtContainer.querySelector
            ? berichtContainer.querySelector('.bericht-html')
            : (berichtContainer.classList && berichtContainer.classList.contains('bericht-html')
                ? berichtContainer
                : null);
        if (berichtHtml) {
            // Haal de tekst op uit bericht-html (optioneel BSN redactie alleen in export-string)
            const text = maybeRedact(berichtHtml.innerText || berichtHtml.textContent || '');
            
            // Zorg dat font size 9 is voor de brief tekst
            doc.setFontSize(9);
            
            // Voeg tekst toe aan PDF (max 180 karakters per regel)
            const lines = doc.splitTextToSize(text, pageWidth - marginLeft - marginRight);
            
            for (let i = 0; i < lines.length; i++) {
                // Controleer of er nog ruimte is op de huidige pagina
                if (currentY + lineHeight > pageHeight - marginBottom) {
                    // Voeg nieuwe pagina toe
                    doc.addPage();
                    currentY = marginTop;
                }
                
                // Voeg regel toe aan PDF
                doc.text(lines[i], marginLeft, currentY);
                currentY += lineHeight;
            }
        }
        
        // Genereer en download PDF
        const suffix = opts.redactBsn ? ' (geen BSN)' : '';
        const fileName = pdf_bestandsnaam(berichtContainer, kopDatum, kopSpecialisme, kopOrganisatie) + suffix + '.pdf';
        doc.save(fileName);
        
        console.log('Brief geëxporteerd als PDF:', fileName);
        
    } catch (error) {
        console.error('Fout bij PDF export:', error);
        alert('Er is een fout opgetreden bij het exporteren van de PDF: ' + error.message);
    }
}

// Observer voor brief modals (ook als bericht-html later verschijnt)
const briefModalObserver = new MutationObserver((mutations) => {
    let shouldTry = false;
    mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
            if (node.nodeType !== 1) return;
            if (
                (node.classList && (
                    node.classList.contains('modal-dialog') ||
                    node.classList.contains('toon-bericht-container') ||
                    node.classList.contains('bericht-html') ||
                    node.classList.contains('berichtsoort-med-container')
                )) ||
                (node.querySelector && node.querySelector(
                    '.modal-dialog, .toon-bericht-container, .bericht-html, .berichtsoort-med-container'
                ))
            ) {
                shouldTry = true;
            }
        });
    });
    if (shouldTry) {
        setTimeout(addPdfExportButton, 100);
        setTimeout(addPdfExportButton, 500);
    }
});

// Start observer
briefModalObserver.observe(document.body, { childList: true, subtree: true });


///////////////////////////////// JOURNAAL RESIZER (native Bricks layout) ////////////////////////////////////////
// Oude Infused-sleepbalken braken na DOM-wijzigingen. Bricks heeft zelf layout.resize.toggle
// (CTRL+SPACE → H hoofdmenu → L widget aanpassen). Infused zet dunne hit-zones op de grijze
// tussenstroken; 1× klik togglet die native mode. Maten slaat Bricks op in P.settings.layout.

const JOURNAAL_GAP_HIT_CLASS = 'bricks-infused-layout-gap-hit';
let journaalResizer_observer = null;
let journaalResizer_ro = null;
let journaalResizer_refreshTimer = null;

function journaalResizer_getOptionsFromStorage(cb) {
    loadGlobalOptions(function (options) {
        cb(options.journaalResizer !== false);
    });
}

function journaalResizer_activePatientId() {
    const m = (window.location.pathname || '').match(/\/s\/consult\/(\d+)/i)
        || (window.location.pathname || '').match(/\/consult\/(\d+)/i);
    return m ? m[1] : null;
}

function journaalResizer_findActiveShell() {
    const patientId = journaalResizer_activePatientId();
    const renderers = Array.from(document.querySelectorAll('.layout-renderer.layout-grid'));
    if (!renderers.length) return null;

    if (!patientId) {
        return renderers.find((el) => el.querySelector('.journaal')) || renderers[0];
    }

    // Prefer layout that belongs to the active consult route / sidebar item.
    const scoped = renderers.find((el) => {
        if (!el.querySelector('.journaal')) return false;
        const host = el.closest('[class*="consult"], .sidebar-item, .consult-content, .page-content') || el.parentElement;
        if (!host) return true;
        const hrefHit = host.querySelector(
            `a[href*="/consult/${patientId}"], a[href*="/s/consult/${patientId}"]`
        );
        if (hrefHit) return true;
        // Visible journaal while URL already points at this patient.
        return el.offsetParent !== null;
    });
    return scoped || renderers.find((el) => el.querySelector('.journaal') && el.offsetParent !== null) || null;
}

function journaalResizer_clearHits(root) {
    const scope = root || document;
    scope.querySelectorAll('.' + JOURNAAL_GAP_HIT_CLASS).forEach((n) => n.remove());
}

function journaalResizer_onGapClick(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!window.bricksBridge || typeof window.bricksBridge.toggleLayoutResize !== 'function') {
        console.warn('Layout resize: bridge niet beschikbaar');
        return;
    }
    window.bricksBridge.toggleLayoutResize().then((result) => {
        console.log('Layout resize toggle:', result);
    }).catch((err) => {
        console.warn('Layout resize toggle mislukt:', err);
    });
}

function journaalResizer_placeGapHitsForGrid(grid) {
    if (!grid || grid.offsetParent === null) return;
    const cs = getComputedStyle(grid);
    if (cs.display !== 'grid' && cs.display !== 'inline-grid') return;

    const colGap = parseFloat(cs.columnGap) || 0;
    const rowGap = parseFloat(cs.rowGap) || 0;
    if (colGap < 2 && rowGap < 2) return;

    const gridRect = grid.getBoundingClientRect();
    const kids = Array.from(grid.children).filter((el) => {
        if (el.classList && el.classList.contains(JOURNAAL_GAP_HIT_CLASS)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    });
    if (kids.length < 2) return;

    if (getComputedStyle(grid).position === 'static') {
        grid.style.position = 'relative';
    }

    const hitMin = 8;

    for (let i = 0; i < kids.length - 1; i++) {
        const a = kids[i].getBoundingClientRect();
        const b = kids[i + 1].getBoundingClientRect();

        // Vertical gap between columns (side-by-side)
        if (colGap >= 2 && b.left > a.right - 1) {
            const gapLeft = a.right - gridRect.left;
            const gapWidth = Math.max(colGap, b.left - a.right);
            const hit = document.createElement('div');
            hit.className = JOURNAAL_GAP_HIT_CLASS;
            hit.title = 'Klik om widget-grootte aan te passen (CTRL+SPACE, H, L)';
            hit.setAttribute('data-gap', 'col');
            hit.style.cssText = [
                'position:absolute',
                `left:${gapLeft}px`,
                `width:${Math.max(gapWidth, hitMin)}px`,
                'top:0',
                'bottom:0',
                'cursor:col-resize',
                'z-index:20',
                'background:transparent'
            ].join(';');
            hit.addEventListener('mouseenter', () => {
                hit.style.background = 'rgba(0,0,0,0.06)';
            });
            hit.addEventListener('mouseleave', () => {
                hit.style.background = 'transparent';
            });
            hit.addEventListener('click', journaalResizer_onGapClick);
            grid.appendChild(hit);
        }

        // Horizontal gap between rows (stacked)
        if (rowGap >= 2 && b.top > a.bottom - 1) {
            const gapTop = a.bottom - gridRect.top;
            const gapHeight = Math.max(rowGap, b.top - a.bottom);
            const hit = document.createElement('div');
            hit.className = JOURNAAL_GAP_HIT_CLASS;
            hit.title = 'Klik om widget-grootte aan te passen (CTRL+SPACE, H, L)';
            hit.setAttribute('data-gap', 'row');
            hit.style.cssText = [
                'position:absolute',
                `top:${gapTop}px`,
                `height:${Math.max(gapHeight, hitMin)}px`,
                'left:0',
                'right:0',
                'cursor:row-resize',
                'z-index:20',
                'background:transparent'
            ].join(';');
            hit.addEventListener('mouseenter', () => {
                hit.style.background = 'rgba(0,0,0,0.06)';
            });
            hit.addEventListener('mouseleave', () => {
                hit.style.background = 'transparent';
            });
            hit.addEventListener('click', journaalResizer_onGapClick);
            grid.appendChild(hit);
        }
    }
}

function journaalResizer_refreshHits() {
    journaalResizer_getOptionsFromStorage(function (enabled) {
        if (!enabled) {
            journaalResizer_clearHits(document);
            return;
        }
        const shell = journaalResizer_findActiveShell();
        journaalResizer_clearHits(document);
        if (!shell) return;

        // Native handles when already resizing — geen extra hit-zones nodig.
        if (shell.classList.contains('resize-active') || document.querySelector('.layout-renderer.resize-active')) {
            return;
        }

        const grids = [shell].concat(
            Array.from(shell.querySelectorAll('.layout-grid, .layout-flex.layout-flex-column'))
        );
        const seen = new Set();
        grids.forEach((g) => {
            if (!g || seen.has(g)) return;
            seen.add(g);
            journaalResizer_placeGapHitsForGrid(g);
        });
    });
}

function journaalResizer_scheduleRefresh() {
    if (journaalResizer_refreshTimer) clearTimeout(journaalResizer_refreshTimer);
    journaalResizer_refreshTimer = setTimeout(() => {
        journaalResizer_refreshTimer = null;
        journaalResizer_refreshHits();
    }, 120);
}

function journaalResizer_setup() {
    journaalResizer_getOptionsFromStorage(function (enabled) {
        if (!enabled) {
            journaalResizer_clearHits(document);
            return;
        }
        if (journaalResizer_observer) journaalResizer_observer.disconnect();
        journaalResizer_observer = new MutationObserver((mutations) => {
            // Ignore our own hit-zone DOM noise
            const relevant = mutations.some((m) => {
                const nodes = []
                    .concat(Array.from(m.addedNodes || []))
                    .concat(Array.from(m.removedNodes || []));
                if (!nodes.length && m.type === 'attributes') return true;
                return nodes.some((n) => !(n.classList && n.classList.contains(JOURNAAL_GAP_HIT_CLASS)));
            });
            if (relevant) journaalResizer_scheduleRefresh();
        });
        journaalResizer_observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style']
        });

        if (journaalResizer_ro) {
            try { journaalResizer_ro.disconnect(); } catch (e) { /* ignore */ }
        }
        journaalResizer_ro = new ResizeObserver(() => journaalResizer_scheduleRefresh());
        journaalResizer_ro.observe(document.body);

        journaalResizer_scheduleRefresh();
    });
}

journaalResizer_setup();

///////////////////////////////// ENTER = NIEUWE REGEL IN "WIJZIG CONTACT" ////////////////////////////////////////
// Bricks vangt Enter af in de S/O/P-velden van "Wijzig contact" (zonder de instelling "Enter = volgende regel"
// gebeurt er niets; een nieuwe regel kan alleen met spatie + Enter). Wij laten Enter de gewone nieuwe regel
// maken door het event vóór Bricks' eigen handler te stoppen; de browser voegt de regel zelf in (input-event,
// dus Vue krijgt de tekst gewoon). Tab gaat al naar het volgende veld. E blijft van Bricks (ICPC-keuze).
let enterNieuweRegel_aan = true;

function enterNieuweRegel_isVeld(el) {
    if (!el || el.tagName !== 'TEXTAREA' || !el.closest('.deelcontact .form-textbox')) return false;
    const rij = el.closest('.soep-content-input');
    const letter = rij ? rij.textContent.trim().charAt(0) : '';
    return letter === 'S' || letter === 'O' || letter === 'P';
}

function enterNieuweRegel_setup() {
    loadGlobalOptions((options) => { enterNieuweRegel_aan = options.enterNieuweRegel !== false; });
    try {
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'sync' && changes.enterNieuweRegel) enterNieuweRegel_aan = changes.enterNieuweRegel.newValue !== false;
        });
    } catch (e) { /* extensie herladen */ }
    window.addEventListener('keydown', (e) => {
        if (!enterNieuweRegel_aan || e.key !== 'Enter' || e.isComposing) return;
        if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return; // sneltoetsen van Bricks laten staan
        if (!enterNieuweRegel_isVeld(e.target)) return;
        e.stopImmediatePropagation(); // geen preventDefault: de browser zet de nieuwe regel
    }, true);
}

enterNieuweRegel_setup();

///////////////////////////////// OPSLAAN-KNOP ONDER HET SOEP-INVOERBLOK IN HET JOURNAAL ///////////////////////////
// Het invoerblok onderaan het journaal (.soep-control.soep-standalone) heeft geen Opslaan-knop: zonder de
// Bricks-instelling "Enter = volgende regel" kan opslaan alleen met Shift+Enter. Bricks' eigen keydown-handler
// op de textarea: Ctrl+Enter = iets anders, Shift+Enter = opslaan, daarna settings.soep.enterIsEnter.
// De knop stuurt dus Shift+Enter naar het veld: Bricks' eigen opslaan met al zijn controles.
// Op de Mac ook ⌘+Enter (Ctrl+Enter is van Bricks, dus op Windows blijft het Shift+Enter).
const SOEP_OPSLAAN_CLASS = 'bi-soep-opslaan';
const SOEP_IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
let soepOpslaan_aan = true;
let soepOpslaan_timer = null;

function soepOpslaan_velden(blok) {
    return Array.from(blok.querySelectorAll('.soep-content-input textarea'));
}

function soepOpslaan_verstuur(veld) {
    if (!veld) return;
    veld.focus();
    veld.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, shiftKey: true, bubbles: true, cancelable: true
    }));
}

function soepOpslaan_bijwerken(blok) {
    const velden = soepOpslaan_velden(blok);
    const inhoud = blok.querySelector('.soep-content');
    if (!velden.length || !inhoud) return;
    let rij = inhoud.querySelector(':scope > .' + SOEP_OPSLAAN_CLASS);
    if (!rij) {
        rij = document.createElement('div');
        rij.className = SOEP_OPSLAAN_CLASS;
        rij.style.cssText = 'display:flex;justify-content:flex-end;padding:4px 0 2px;';
        const knop = document.createElement('button');
        knop.type = 'button';
        knop.title = 'Contact opslaan (zelfde als ' + (SOEP_IS_MAC ? '⌘+Enter of ' : '') + 'Shift+Enter)';
        knop.style.cssText = 'display:inline-flex;align-items:center;gap:6px;border:0;border-radius:4px;padding:3px 12px;'
            + 'background:#58b89d;color:#fff;font-size:12px;font-weight:600;cursor:pointer;line-height:18px;';
        knop.append('Opslaan');
        const hint = document.createElement('span');
        hint.textContent = SOEP_IS_MAC ? '⌘↵' : '⇧↵';
        hint.style.cssText = 'font-weight:400;opacity:0.75;font-size:11px;';
        knop.appendChild(hint);
        // mousedown: focus niet uit het veld halen vóór de klik (Bricks kan bij blur al iets doen).
        knop.addEventListener('mousedown', (e) => e.preventDefault());
        knop.addEventListener('click', () => {
            const vs = soepOpslaan_velden(blok);
            const actief = vs.includes(document.activeElement) ? document.activeElement : null;
            soepOpslaan_verstuur(actief || vs[vs.length - 1]);
        });
        rij.appendChild(knop);
        inhoud.appendChild(rij);
    }
    // Rechts gelijk met de velden (niet met de vergroot-icoontjes ernaast).
    const laatste = velden[velden.length - 1];
    if (laatste.offsetParent) {
        const pad = parseFloat(getComputedStyle(inhoud).paddingRight) || 0;
        const gat = Math.round(inhoud.getBoundingClientRect().right - pad - laatste.getBoundingClientRect().right);
        rij.style.paddingRight = Math.max(0, gat) + 'px';
    }
    // Alleen zichtbaar als er iets is ingevuld: een leeg blok blijft rustig.
    rij.style.visibility = velden.some((v) => v.value.trim()) ? 'visible' : 'hidden';
}

function soepOpslaan_alles() {
    soepOpslaan_timer = null;
    const blokken = document.querySelectorAll('.soep-control.soep-standalone');
    blokken.forEach((blok) => {
        if (soepOpslaan_aan) soepOpslaan_bijwerken(blok);
        else blok.querySelectorAll('.' + SOEP_OPSLAAN_CLASS).forEach((n) => n.remove());
    });
}

function soepOpslaan_plan() {
    if (!soepOpslaan_timer) soepOpslaan_timer = setTimeout(soepOpslaan_alles, 150);
}

function soepOpslaan_setup() {
    loadGlobalOptions((options) => {
        soepOpslaan_aan = options.soepOpslaanKnop !== false;
        soepOpslaan_plan();
    });
    try {
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'sync' || !changes.soepOpslaanKnop) return;
            soepOpslaan_aan = changes.soepOpslaanKnop.newValue !== false;
            soepOpslaan_plan();
        });
    } catch (e) { /* extensie herladen */ }
    new MutationObserver(soepOpslaan_plan).observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('input', (e) => {
        if (e.target && e.target.closest && e.target.closest('.soep-control.soep-standalone')) soepOpslaan_plan();
    }, true);
    if (SOEP_IS_MAC) {
        window.addEventListener('keydown', (e) => {
            if (!soepOpslaan_aan || e.key !== 'Enter' || !e.metaKey || e.shiftKey || e.ctrlKey || e.altKey || e.isComposing) return;
            const veld = e.target;
            if (!veld || veld.tagName !== 'TEXTAREA' || !veld.closest('.soep-control.soep-standalone .soep-content-input')) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            soepOpslaan_verstuur(veld);
        }, true);
    }
}

soepOpslaan_setup();

///////////////////////////////// DECLAREREN NIET METEEEN OP GEBEURD ZETTEN //////////////////////////////////////////////////////////////

let declareer_opGebeurdCheckbox = null;

function declareer_nietMeteenOpGebeurdZetten(headerDiv) {
    console.log("declareer_nietMeteenOpGebeurdZetten");
    headerDiv.textContent = 'Declareren :)'; //om te laten zien dat het werkt, en dan vindt declereer_observer hem niet meer voor nu
    // zoeken naar de checkbox met de label "Op gebeurd zetten afspraak 00:00" en zet deze uit
    document.querySelectorAll('.form-checkbox[disabled="false"]').forEach(cb => {
        const label = cb.textContent.trim();
        if (label.includes('Op gebeurd zetten afspraak')) {
            declareer_opGebeurdCheckbox = cb;
            const input = cb.querySelector('input[type="checkbox"]');
            if (input && input.checked) {
                input.checked = false;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
    });
    // knop toevoegen "einde consult en afhandelen"
    const btnbarRight = declareer_knoppenbalk();
    if (btnbarRight && !btnbarRight.querySelector('.btn-einde-consult')) {
        const btn = document.createElement('button');
        btn.setAttribute('data-button', 'true');
        btn.className = 'btn btn-widget btn-secondary btn-einde-consult';
        btn.textContent = '';
        btn.appendChild(document.createTextNode('✅ '));
        btn.appendChild(document.createTextNode('Einde consult en afhandelen'));
        btn.addEventListener('click', function() {
            //zet weer op consult afgehandeld
            if (declareer_opGebeurdCheckbox) {
                const input = declareer_opGebeurdCheckbox.querySelector('input[type="checkbox"]');
                if (input) {
                    input.checked = true;
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }
            // Bij de klik opnieuw zoeken: Bricks kan de balk intussen opnieuw getekend hebben.
            const afsluiten = declareer_afsluitKnop();
            if (afsluiten) afsluiten.click();
            else console.warn('Bricks Infused: knop om het consult af te sluiten niet gevonden in Declareren');
        });
        btnbarRight.appendChild(btn);
    }
    
}

// De knoppen van Bricks in het Declareren-venster ("No show", "Consult continueren", "Sluit dossier", …).
// Niet op de exacte div-structuur leunen: de balk is de ouder van Bricks' eigen knoppen met data-training="knop:…".
function declareer_venster() {
    const kop = Array.from(document.querySelectorAll('.modal-dialog .modal-header'))
        .find((h) => /^Declareren/.test(h.textContent.trim()));
    return (kop && kop.closest('.modal-dialog')) || document.querySelector('.declaratie-content-container');
}

function declareer_knoppenbalk() {
    // Eerst de vaste plek (rechts in de knoppenbalk, waar de knop altijd stond).
    const vast = document.querySelector('.declaratie-content-container .widget-btnbar .buttonbar .right');
    if (vast) return vast;
    const venster = declareer_venster();
    if (!venster) return null;
    const rechts = venster.querySelector('.buttonbar .right');
    if (rechts) return rechts;
    // Anders: naast de afsluitknop van Bricks (niet zomaar de eerste knop:…, die kan links staan).
    const afsluiten = declareer_afsluitKnop();
    return afsluiten ? afsluiten.parentElement : null;
}

// De knop die het consult afsluit. Voorkeur: Bricks' vaste code knop:CLOSE (tekst was "Einde consult",
// sinds dec 2026 "Sluit dossier"); anders op tekst; anders de enige knop:… die geen no-show/continueren is.
function declareer_afsluitKnop() {
    const venster = declareer_venster();
    if (!venster) return null;
    const knoppen = Array.from(venster.querySelectorAll('button')).filter((b) => !b.classList.contains('btn-einde-consult'));
    const opCode = knoppen.find((b) => /^knop:(CLOSE|EINDE|AFHANDELEN|AFSLUITEN)/i.test(b.getAttribute('data-training') || ''));
    if (opCode) return opCode;
    const opTekst = knoppen.find((b) => /^(einde consult|sluit dossier|afhandelen|dossier sluiten|consult afsluiten)$/i.test(b.textContent.trim()));
    if (opTekst) return opTekst;
    const overig = knoppen.filter((b) => /^knop:/.test(b.getAttribute('data-training') || '')
        && !/^knop:(NOSHOW|CONTINUE)/i.test(b.getAttribute('data-training')));
    return overig.length === 1 ? overig[0] : null;
}

let declareer_observer = new MutationObserver(() => {
    const headerDiv = document.querySelector('.modal-dialog.nopadding div.modal-header');
    if (headerDiv && headerDiv.textContent == 'Declareren') {
        declareer_nietMeteenOpGebeurdZetten(headerDiv);
    }
});

declareer_observer.observe(document.body, { childList: true, subtree: true });

/////////////////////////////// JUVOLY //////////////////////////////////////////////////////////////
// Oude iframe-aanpak verwijderd (Permissions-Policy blokkeert microfoon in Bricks).
// Nieuwe tab-integratie: content_juvoly_bricks.js + content_juvoly.js + background bridge.

///////////////////////////////// MEDICIJN MARKERINGEN //////////////////////////////////////////////////////////////
// Autorisatielijst: arceer risico-medicatie. Bricks DOM wisselt containers; match op
// stabiele classes (.rapport44-recept-regel + title) en normaliseer diakritische
// tekens (codeïne vs CODEINE). Geen API — puur DOM.

const MEDICIJN_MARK_ATTR = 'data-bricks-infused-medicijn';

// Groepen (naam, kleur, woorden) staan in medicijn_groepen.js en zijn instelbaar in de opties.
const MEDICIJN_LEGENDA_CLASS = 'bi-medicijn-legenda';

function medicijn_normalize(text) {
    return String(text || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function medicijn_findRapportRoot() {
    // Oude selector (pre-2026): .autorisatieview.controls .area-rapportdetails
    const legacy = document.querySelector('.autorisatieview.controls .area-rapportdetails');
    if (legacy && legacy.offsetParent !== null) return legacy;

    const scroll = document.querySelector('.rapport-nothtml-content-scroll');
    if (scroll && scroll.offsetParent !== null) return scroll;

    const container = document.querySelector('.rapport-nothtml-container');
    if (container && container.offsetParent !== null) return container;

    // Laatste redmiddel op autorisatie-route: elk zichtbaar recept-blok
    if ((window.location.pathname || '').includes('/autorisatie')) {
        const any = document.querySelector('.rapport44-recept');
        if (any) return any.closest('.widget-content, .rapport-nothtml-container, main, body') || document.body;
    }
    return null;
}

function medicijn_findNameEl(receptRegel) {
    return (
        receptRegel.querySelector('.cursor-pointer[title="Bekijk voorschrijfgeschiedenis"]') ||
        receptRegel.querySelector('[title="Bekijk voorschrijfgeschiedenis"]') ||
        receptRegel.querySelector('.cursor-pointer')
    );
}

function medicijn_clearRegel(receptRegel) {
    receptRegel.querySelectorAll('.bi-med-lab').forEach((n) => n.remove());
    delete receptRegel.__biGroep;
    receptRegel.style.backgroundColor = '';
    receptRegel.style.backgroundImage = '';
    receptRegel.style.backgroundRepeat = '';
    receptRegel.style.backgroundPosition = '';
    receptRegel.style.backgroundSize = '';
    receptRegel.style.opacity = '';
    receptRegel.classList.remove(...Array.from(receptRegel.classList).filter((c) => c.startsWith('medicijn-')));
    receptRegel.removeAttribute(MEDICIJN_MARK_ATTR);
}

// Watermerk vooraan in de regel (groepen met stijl 'strook'): icoon per groep (Health Icons, zie
// medicijn_iconen.js), of de eerste letter van de naam. Half doorzichtig, achter Bricks' waarschuwing.
function medicijn_icoonUrl(groep, dekking) {
    // Eigen groepen hebben een lichte kleur: icoon dan in een donkere variant.
    const kleur = groep.kleurStrook || medicijn_donker(groep.kleur || '#666666');
    const svg = medicijn_icoonSvg(groep.icoon, groep.naam, kleur, dekking);
    return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
}

// #rrggbb → 45% donkerder, voor lichte (pastel)kleuren van eigen groepen.
function medicijn_donker(hex) {
    const m = String(hex).match(/^#([0-9a-f]{6})$/i);
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const d = (v) => Math.round(v * 0.55).toString(16).padStart(2, '0');
    return '#' + d(n >> 16) + d((n >> 8) & 255) + d(n & 255);
}

function medicijn_watermerk(receptRegel, groep) {
    const h = receptRegel.offsetHeight || 40;
    const maat = Math.max(24, Math.min(h - 2, 44));
    receptRegel.style.backgroundImage = medicijn_icoonUrl(groep, 0.3);
    receptRegel.style.backgroundRepeat = 'no-repeat';
    receptRegel.style.backgroundPosition = '-4px center';
    receptRegel.style.backgroundSize = `${maat}px ${maat}px`;
}

// Eén regel boven de lijst: links het locatiefilter, rechts een compacte legenda. Beide worden los
// van elkaar opnieuw opgebouwd; deze container blijft staan (ook als alle recepten verborgen zijn).
function medicijn_kopbalk(root) {
    let kop = root.querySelector('.bi-autorisatie-kop');
    if (!kop) {
        kop = document.createElement('div');
        kop.className = 'bi-autorisatie-kop';
        kop.style.cssText = 'display:flex;flex-wrap:wrap;align-items:flex-start;gap:6px 16px;margin:4px 0 8px 0;font-size:12px;';
    }
    const eerste = root.querySelector('.rapport44-recept');
    if (eerste && eerste.parentElement) {
        if (kop.nextElementSibling !== eerste) eerste.parentElement.insertBefore(kop, eerste);
    } else if (!kop.parentElement) {
        root.insertBefore(kop, root.firstChild);
    }
    return kop;
}

// Compacte legenda: per groep in deze lijst alleen het icoon (of bij rij-groepen een gekleurd blokje)
// met het aantal; naam in de tooltip. Klik = markeren: regels van andere groepen half doorzichtig.
function medicijn_toonLegenda(root, gevonden) {
    const kop = medicijn_kopbalk(root);
    kop.querySelectorAll('.' + MEDICIJN_LEGENDA_CLASS).forEach((n) => n.remove());
    const groepen = Object.values(gevonden);
    if (!gevonden[root.__biMarkGroep]) root.__biMarkGroep = null;
    if (!groepen.length) return;
    const legenda = document.createElement('div');
    legenda.className = MEDICIJN_LEGENDA_CLASS;
    legenda.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-left:auto;';
    groepen.forEach(({ groep, aantal }) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.dataset.groep = groep.id;
        chip.title = `${groep.naam} — ${aantal} ${aantal === 1 ? 'regel' : 'regels'} (klik om te markeren)`;
        chip.textContent = String(aantal);
        chip.style.cssText = 'display:inline-flex;align-items:center;height:20px;border-radius:10px;cursor:pointer;font-size:11px;color:#333;'
            + 'border:1px solid rgba(0,0,0,0.12);'
            + (groep.stijl === 'strook'
                ? `background:#fff ${medicijn_icoonUrl(groep, 0.85)} no-repeat 3px center / 15px 15px;padding:0 6px 0 21px;`
                : `background:#fff;padding:0 6px 0 4px;`);
        if (groep.stijl !== 'strook') {
            const blokje = document.createElement('span');
            blokje.style.cssText = `display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:4px;background:${groep.kleur};border:1px solid rgba(0,0,0,0.15);`;
            chip.insertBefore(blokje, chip.firstChild);
        }
        chip.addEventListener('click', () => {
            root.__biMarkGroep = root.__biMarkGroep === groep.id ? null : groep.id;
            medicijn_pasMarkeringToe(root);
        });
        legenda.appendChild(chip);
    });
    kop.appendChild(legenda);
    medicijn_pasMarkeringToe(root);
}

// Eén groep per regel: de eerste in de lijst wint.
function medicijn_groepVoorNaam(groepen, naam) {
    const naamNorm = medicijn_normalize(naam);
    return groepen.find((groep) =>
        // "fluticason+neus": alle delen moeten in de naam staan.
        groep.woordenNorm.some((w) => w.split('+').every((d) => naamNorm.includes(d)))
        && !groep.nietNorm.some((w) => naamNorm.includes(w))) || null; // bv. neusspray bij longmedicatie
}

// "Gemarkeerd goedkeuren" links van Bricks' "Alles goedkeuren": keurt de nog open regels van de in de
// legenda gemarkeerde groep goed, alleen in zichtbare recepten (locatie- en zoekfilter tellen mee).
// Net als "Alles goedkeuren" alleen in Bricks' model; verwerken doet de gebruiker zelf.
const MEDICIJN_GEMARKEERD_CLASS = 'bi-gemarkeerd-goedkeuren';

function medicijn_gemarkeerdKnop(root) {
    const alles = [...document.querySelectorAll('button')].find((b) => /^Alles goedkeuren$/i.test((b.textContent || '').trim()));
    let knop = document.querySelector('.' + MEDICIJN_GEMARKEERD_CLASS);
    if (!alles) {
        if (knop) knop.remove();
        return;
    }
    if (!knop) {
        knop = document.createElement('button');
        knop.type = 'button';
        knop.textContent = 'Gemarkeerd goedkeuren';
        knop.addEventListener('click', () => {
            knop.blur(); // anders blijft Bricks' focus-kleur (donkergroen) staan
            medicijn_gemarkeerdGoedkeuren(medicijn_findRapportRoot() || root, knop);
        });
    }
    // Zelfde maat als Bricks' knop, kleur zoals "Export" in het briefvenster (pastelgroen, groene letters).
    knop.className = [...alles.classList].filter((c) => !/^btn-(primary|secondary|success|danger|warning|info|light|dark)(-light)?$/.test(c))
        .concat('btn-secondary-light', MEDICIJN_GEMARKEERD_CLASS).join(' ');
    [...alles.attributes].forEach((a) => { if (a.name.startsWith('data-v-')) knop.setAttribute(a.name, ''); });
    if (alles.style.cssText) knop.style.cssText = alles.style.cssText;
    if (knop.nextElementSibling !== alles) alles.parentElement.insertBefore(knop, alles);
    medicijn_werkGemarkeerdKnopBij(root);
}

function medicijn_werkGemarkeerdKnopBij(root) {
    const knop = document.querySelector('.' + MEDICIJN_GEMARKEERD_CLASS);
    if (!knop) return;
    const groep = root.__biMarkGroep && (root.__biGroepen || []).find((g) => g.id === root.__biMarkGroep);
    knop.disabled = !groep;
    knop.style.opacity = groep ? '' : '0.5';
    knop.title = groep
        ? `Keurt alle nog open regels "${groep.naam}" goed in de zichtbare recepten`
        : 'Markeer eerst een medicatiegroep (klik op een icoon boven de lijst)';
}

async function medicijn_gemarkeerdGoedkeuren(root, knop) {
    const groep = root.__biMarkGroep && (root.__biGroepen || []).find((g) => g.id === root.__biMarkGroep);
    if (!groep || knop.__biBezig) return;
    knop.__biBezig = true;
    try {
        if (root.__biLocVerborgen && !(await medicijn_syncVerborgen(root, false))) {
            window.alert('Het locatiefilter kon niet worden toegepast; er is niets goedgekeurd.');
            return;
        }
        const recepten = await window.bricksBridge.autorisatieOpenRegels();
        const items = [];
        (recepten || []).forEach((r) => {
            if (!r.show) return;
            r.regels.forEach((g) => {
                if (!g.open || medicijn_groepVoorNaam(root.__biGroepen, g.naam) !== groep) return;
                if (g.status !== 'Afgekeurd' && g.status !== 'Goedgekeurd') items.push({ i: r.i, j: g.j });
            });
        });
        if (!items.length) {
            window.alert(`Geen open regels "${groep.naam}" om goed te keuren.`);
            return;
        }
        // Geen bevestiging: dit zet alleen de status, Bricks' "Bevestigen" verwerkt het pas echt.
        const res = await window.bricksBridge.autorisatieZetStatus(items, 'Goedgekeurd');
        if (res.zonderProxy) {
            window.alert(`${res.zonderProxy} regel(s) konden niet worden goedgekeurd; controleer de lijst.`);
        }
    } catch (e) {
        console.warn('Gemarkeerd goedkeuren mislukt', e);
        window.alert('Gemarkeerd goedkeuren is mislukt; er is mogelijk niets goedgekeurd. Controleer de lijst.');
    } finally {
        knop.__biBezig = false;
    }
}

function medicijn_pasMarkeringToe(root) {
    const id = root.__biMarkGroep;
    root.querySelectorAll('.rapport44-recept-regel').forEach((rr) => {
        rr.style.opacity = id && rr.getAttribute(MEDICIJN_MARK_ATTR) !== id ? '0.3' : '';
    });
    root.querySelectorAll('.' + MEDICIJN_LEGENDA_CLASS + ' [data-groep]').forEach((chip) => {
        const aan = chip.dataset.groep === id;
        chip.style.boxShadow = aan ? '0 0 0 2px #2c7a7b' : '';
        chip.style.opacity = id && !aan ? '0.5' : '';
    });
    medicijn_werkGemarkeerdKnopBij(root);
}

function medicijn_markeringen() {
    console.log('medicijn_markeringen called');

    loadGlobalOptions(function (options) {
        if (!options.medicijnMarkeringen) {
            console.log('Medicijn markeringen disabled, skipping');
            return;
        }

        const root = medicijn_findRapportRoot();
        if (!root) {
            console.log('Rapport/recept root not found, skipping medicijn markeringen');
            return;
        }

        const recepten = root.querySelectorAll('.rapport44-recept');
        console.log(`Found ${recepten.length} recepten to process`);
        if (!recepten.length) {
            // Alles weggefilterd op locatie: de filterknoppen moeten blijven staan.
            if (options.medicijnLocaties !== false && root.querySelector('.' + MEDICIJN_LOC_FILTER_CLASS)) {
                medicijn_toonLocaties(root, recepten, options).catch((e) => console.warn('Locaties in autorisatie mislukt', e));
            }
            return;
        }

        const groepen = medicijn_groepenUitOpties(options)
            .filter((g) => g.aan !== false && Array.isArray(g.woorden) && g.woorden.length)
            .map((g) => Object.assign({}, g, {
                woordenNorm: g.woorden.map(medicijn_normalize).filter(Boolean),
                nietNorm: (g.woordenNiet || []).map(medicijn_normalize).filter(Boolean)
            }));
        const gevonden = {};

        recepten.forEach((recept) => {
            medicijn_markeerUitgeschreven(recept);
            const receptRegels = recept.querySelectorAll('.rapport44-recept-regel');
            receptRegels.forEach((receptRegel) => {
                medicijn_clearRegel(receptRegel);

                const medicijnDiv = medicijn_findNameEl(receptRegel);
                if (!medicijnDiv) return;

                const medicijnNaam = medicijnDiv.textContent.trim();
                const groep = medicijn_groepVoorNaam(groepen, medicijnNaam);
                if (groep) {
                    console.log(`${groep.id} gevonden: ${medicijnNaam}`);
                    // Oorspronkelijke risicogroepen: hele regel. Overige groepen: alleen een icoon (watermerk)
                    // vooraan, zodat de risicomedicatie eruit blijft springen.
                    if (groep.stijl === 'strook') {
                        medicijn_watermerk(receptRegel, groep);
                    } else {
                        receptRegel.style.backgroundColor = groep.kleur;
                    }
                    receptRegel.classList.add('medicijn-' + groep.id);
                    receptRegel.setAttribute(MEDICIJN_MARK_ATTR, groep.id);
                    receptRegel.__biGroep = groep;
                    gevonden[groep.id] = gevonden[groep.id] || { groep, aantal: 0 };
                    gevonden[groep.id].aantal++;
                }

                // "1 herhalingen" accent (exacte tekst zoals Bricks toont)
                const herhalingenDiv = receptRegel.querySelector('.flex-grow');
                if (herhalingenDiv && herhalingenDiv.textContent.trim() === '1 herhalingen') {
                    herhalingenDiv.style.backgroundColor = '#ff8c00';
                    herhalingenDiv.style.padding = '2px 4px';
                    herhalingenDiv.style.borderRadius = '3px';
                }
            });
        });
        root.__biGroepen = groepen;
        medicijn_toonLegenda(root, gevonden);
        medicijn_gemarkeerdKnop(root);
        if (options.medicijnLabwaarden !== false) {
            medicijn_toonLabwaarden(recepten).catch((e) => console.warn('Labwaarden in autorisatie mislukt', e));
        }
        if (options.medicijnLocaties !== false) {
            medicijn_toonLocaties(root, recepten, options).catch((e) => console.warn('Locaties in autorisatie mislukt', e));
        }
    });
}

// --- Recente labwaarden achter het medicijn (bv. eGFR bij een DOAC) -----------------------------
// patientId per recept komt uit de bridge (GetReceptRegels); de uitslagen met één call per patiënt
// via LabBepalingMeting.GetUitslagenByWCIACodes (heeft toegang vanuit de autorisatie).

const MEDICIJN_LAB_CACHE = new Map(); // patientId → Promise<{ key: { tekst, getal, datum, afwijkend, naam } }>

function medicijn_rv(res) {
    return res && res.ReturnValue !== undefined ? res.ReturnValue : res;
}

function medicijn_labVoorPatient(patientId) {
    if (!MEDICIJN_LAB_CACHE.has(patientId)) {
        MEDICIJN_LAB_CACHE.set(patientId, (async () => {
            const codeKey = new Map();
            Object.entries(MEDICIJN_LABWAARDEN).forEach(([key, def]) => def.codes.forEach((c) => codeKey.set(c, key)));
            const groepen = medicijn_rv(await window.bricksBridge.doApi(
                'LabBepalingMeting', 'GetUitslagenByWCIACodes', { patientId, codes: [...codeKey.keys()] }, true)) || [];
            const nieuwste = {};
            groepen.forEach((g) => (g.Uitslagen || []).forEach((u) => {
                const key = codeKey.get(u.Memo) || codeKey.get(g.MetingType && g.MetingType.WCIAMemo);
                const datum = new Date(u.Datum);
                // Lege keuze-uitslagen (oude registraties: WaardeDisplay "" en Waarde "0") overslaan.
                if (!key || isNaN(datum) || (!u.WaardeDisplay && (u.Waarde == null || Number(u.Waarde) === 0))) return;
                if (nieuwste[key] && nieuwste[key].datum >= datum) return;
                const def = MEDICIJN_LABWAARDEN[key];
                nieuwste[key] = def.keuze ? {
                    // Keuze-meetwaarde (hoofdbehandelaar, ketenzorg): antwoordtekst én -nummer bewaren.
                    tekst: String(u.WaardeDisplay || ''),
                    waarde: u.Waarde,
                    datum,
                    naam: u.MetingOmschrijving || (g.MetingType && g.MetingType.Naam) || def.label
                } : {
                    // Zonder eenheid in het labeltje ("HbA1c 53 mrt'26"); de eenheid staat in de tooltip.
                    tekst: medicijn_waardeTekst(u, def),
                    eenheid: u.MetingEenheid || '',
                    getal: parseFloat(String(u.WaardeDisplay).replace(/[<>\s]/g, '').replace(',', '.')),
                    datum,
                    afwijkend: !!u.Afwijkend,
                    naam: u.MetingOmschrijving || (g.MetingType && g.MetingType.Naam) || ''
                };
            }));
            return nieuwste;
        })().catch((e) => {
            MEDICIJN_LAB_CACHE.delete(patientId);
            throw e;
        }));
    }
    return MEDICIJN_LAB_CACHE.get(patientId);
}

// "mrt'26"
function medicijn_maandJaar(d) {
    const maanden = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
    return maanden[d.getMonth()] + "'" + String(d.getFullYear()).slice(2);
}

// Vast aantal decimalen waar dat hoort (LDL 2,0 i.p.v. "2"): Bricks levert Waarde ×1000 en een
// WaardeDisplay zonder nullen achteraan. "<" of ">" uit de display blijft staan.
function medicijn_waardeTekst(u, def) {
    const disp = String(u.WaardeDisplay || '');
    if (def && def.decimalen != null && u.Waarde != null && /^-?\d+$/.test(String(u.Waarde))) {
        const prefix = (disp.match(/^[<>]=?\s*/) || [''])[0];
        return prefix + (Number(u.Waarde) / 1000).toFixed(def.decimalen).replace('.', ',');
    }
    return disp;
}

// Labwaarden die bij deze regel horen (groep.labAlleen: alleen bij bepaalde middelen, bv. DOAC's).
function medicijn_labKeysVoorRegel(rr) {
    const g = rr.__biGroep;
    if (!g || !(g.lab || []).length) return [];
    if (Array.isArray(g.labNiet) && g.labNiet.length) {
        const naamEl = medicijn_findNameEl(rr);
        const naam = medicijn_normalize(naamEl ? naamEl.textContent : '');
        if (g.labNiet.some((w) => naam.includes(medicijn_normalize(w)))) return [];
    }
    if (Array.isArray(g.labAlleen) && g.labAlleen.length) {
        const naamEl = medicijn_findNameEl(rr);
        const naam = medicijn_normalize(naamEl ? naamEl.textContent : '');
        if (!g.labAlleen.some((w) => naam.includes(medicijn_normalize(w)))) return [];
    }
    return g.lab;
}

// Ketenzorg-badge: hoofdbehandelaar (HA/Spec) en deelname ketenzorgprogramma (Keten+/Keten-).
// Antwoorden van de keuze-meetwaarden: huisarts = 48, specialist = 49, overig/onbekend = 212; ja = 1, nee = 2.
// Bricks geeft de tekst in WaardeDisplay; het nummer kan in Waarde staan (soms ×1000).
function medicijn_keuzeNummer(w) {
    const n = Number(w && w.waarde);
    if (!isFinite(n) || n === 0) return null;
    return n >= 1000 && n % 1000 === 0 ? n / 1000 : n;
}

function medicijn_hoofdbehandelaar(w) {
    if (!w) return null;
    const t = w.tekst.toLowerCase();
    const n = medicijn_keuzeNummer(w);
    if (/huisarts/.test(t) || n === 48) return 'HA';
    if (/specialist/.test(t) || n === 49) return 'Spec';
    return 'HB?'; // overig/onbekend (212)
}

function medicijn_ketenDeelname(w) {
    if (!w) return null;
    const t = w.tekst.toLowerCase().trim();
    const n = medicijn_keuzeNummer(w);
    if (/^ja\b/.test(t) || n === 1) return 'keten ✓';
    if (/^nee\b/.test(t) || n === 2) return 'keten ✗';
    return 'keten ?';
}

function medicijn_ketenKeysVoorRegel(rr) {
    const k = rr.__biGroep && MEDICIJN_KETENZORG[rr.__biGroep.keten];
    return k ? [k.hb, k.kz] : [];
}

// Tweedelig label: [DM | HA · keten ✓]. Groen = huisarts én in de keten (het gewone geval),
// grijs = iets anders (specialist, niet in keten, onbekend of niet geregistreerd).
function medicijn_ketenBadge(rr, labs) {
    const k = rr.__biGroep && MEDICIJN_KETENZORG[rr.__biGroep.keten];
    if (!k) return null;
    const hb = labs[k.hb];
    const kz = labs[k.kz];
    const delen = [medicijn_hoofdbehandelaar(hb), medicijn_ketenDeelname(kz)].filter(Boolean);
    const regel = (w, def, kort) => `${w.naam || def.label}: ${w.tekst || kort} (geregistreerd ${w.datum.toLocaleDateString('nl-NL')})`;
    const titel = [
        hb ? regel(hb, MEDICIJN_LABWAARDEN[k.hb], medicijn_hoofdbehandelaar(hb)) : `Geen hoofdbehandelaar ${k.naam} geregistreerd`,
        kz ? regel(kz, MEDICIJN_LABWAARDEN[k.kz], medicijn_ketenDeelname(kz)) : `Geen deelname ketenzorgprogramma ${k.naam} geregistreerd`
    ].join('\n');
    const groen = delen.includes('HA') && delen.includes('keten ✓');
    const badge = document.createElement('span');
    badge.title = titel;
    badge.style.cssText = 'display:inline-flex;font-size:11px;border-radius:8px;overflow:hidden;white-space:nowrap;cursor:help;'
        + 'border:1px solid ' + (groen ? '#9ae6b4' : '#a0aec0') + ';';
    const prog = document.createElement('span');
    prog.textContent = k.kort;
    prog.style.cssText = 'padding:0 5px;font-weight:600;color:#fff;background:' + (groen ? '#276749' : '#4a5568') + ';';
    const rest = document.createElement('span');
    rest.textContent = delen.length ? delen.join(' · ') : 'niet geregistreerd';
    rest.style.cssText = 'padding:0 5px;' + (groen ? 'background:#f0fff4;color:#276749;' : 'background:#edf2f7;color:#2d3748;');
    badge.append(prog, rest);
    return badge;
}

// 'oranje' = actie nodig: geen waarde of laatste waarde ouder dan 13 maanden.
// 'geel'   = afwijkend: eGFR < 30 (bij DOAC < 50), of afwijkend volgens het lab (niet bij HbA1c).
// ''       = in orde.
// Bij groep.labRustig (bv. GLP-1-agonisten): wel tonen, maar geen oranje als de waarde ontbreekt of oud is.
function medicijn_labNiveau(key, w, groep, rustig) {
    if (!w) return rustig ? '' : 'oranje';
    if ((Date.now() - w.datum.getTime()) > 396 * 86400000) return rustig ? '' : 'oranje';
    if (key === 'egfr' && !isNaN(w.getal)) {
        if (w.getal < 30 || (groep.egfrOranjeOnder && w.getal < groep.egfrOranjeOnder)) return 'geel';
        return '';
    }
    if (key === 'hba1c') return '';
    return w.afwijkend ? 'geel' : '';
}

// Uitgeschreven patiënt: Bricks zet "UITGESCHREVEN" in de (groene) patiëntbalk boven het recept.
// Die balk maken we rood. De balk = het eerste gekleurde (niet witte) blok rond de patiëntnaam.
function medicijn_patientBalk(recept) {
    const naamEl = recept.querySelector('[title^="Open dossier"]');
    for (let el = naamEl; el && el !== recept.parentElement; el = el.parentElement) {
        const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
        if (!m || (m[4] !== undefined && Number(m[4]) === 0)) continue;
        if (Number(m[1]) + Number(m[2]) + Number(m[3]) > 700) continue; // wit/lichtgrijs: niet de balk
        return el;
    }
    return null;
}

function medicijn_markeerUitgeschreven(recept) {
    const oud = recept.querySelector('[data-bi-uitgeschreven]');
    const balk = oud || medicijn_patientBalk(recept);
    if (!balk) return;
    if (/\bUITGESCHREVEN\b/.test(balk.textContent || '')) {
        balk.setAttribute('data-bi-uitgeschreven', '1');
        balk.style.setProperty('background-color', '#c53030', 'important');
        balk.style.setProperty('border-color', '#9b2c2c', 'important');
    } else if (oud) {
        oud.removeAttribute('data-bi-uitgeschreven');
        oud.style.removeProperty('background-color');
        oud.style.removeProperty('border-color');
    }
}

// patientId van een recept-blok, uit de bridge-lijst (GetReceptRegels). Zelfde volgorde als de API;
// voor de zekerheid de naam controleren. Sinds okt 2026 is de title "Open dossier van Dhr. Jansen (47)
// 26-03-1979" en de tekst "… • <zorgverlener>"; de API geeft Patient = "Dhr. Jansen (47) 26-03-1979".
function medicijn_patientIdVoorRecept(recept, i, lijst) {
    const naamEl = recept.querySelector('[title^="Open dossier"]');
    const titel = naamEl ? (naamEl.getAttribute('title') || '') : '';
    const naam = titel.replace(/^Open dossier( van)?\s*/i, '').trim()
        || (naamEl ? naamEl.textContent.split('•')[0].trim() : '');
    const zelfde = (x) => !!x && !!naam && (x.patient.trim() === naam || naam.startsWith(x.patient.trim()));
    let patientId = zelfde(lijst[i]) ? lijst[i].patientId : null;
    if (!patientId) {
        const kandidaten = [...new Set(lijst.filter(zelfde).map((x) => x.patientId))];
        if (kandidaten.length === 1) patientId = kandidaten[0];
    }
    return patientId > 0 ? patientId : null;
}

async function medicijn_toonLabwaarden(receptenDom) {
    const nodig = Array.from(receptenDom).some((r) =>
        Array.from(r.querySelectorAll('.rapport44-recept-regel')).some((rr) =>
            medicijn_labKeysVoorRegel(rr).length || medicijn_ketenKeysVoorRegel(rr).length));
    if (!nodig || !window.bricksBridge) return;
    const lijst = await window.bricksBridge.autorisatieRecepten();
    if (!Array.isArray(lijst) || !lijst.length) return;

    for (let i = 0; i < receptenDom.length; i++) {
        const recept = receptenDom[i];
        const patientId = medicijn_patientIdVoorRecept(recept, i, lijst);
        if (!patientId) continue;

        const regels = Array.from(recept.querySelectorAll('.rapport44-recept-regel'))
            .filter((rr) => medicijn_labKeysVoorRegel(rr).length || medicijn_ketenKeysVoorRegel(rr).length);
        if (!regels.length) continue;
        let labs;
        try {
            labs = await medicijn_labVoorPatient(patientId);
        } catch (e) {
            continue;
        }
        regels.forEach((rr) => {
            rr.querySelectorAll('.bi-med-lab').forEach((n) => n.remove());
            const naamMed = medicijn_findNameEl(rr);
            if (!naamMed) return;
            const houder = document.createElement('span');
            houder.className = 'bi-med-lab';
            houder.style.cssText = 'display:inline-flex;gap:4px;margin-left:8px;vertical-align:middle;';
            const g = rr.__biGroep || {};
            const naamNorm = medicijn_normalize(naamMed.textContent);
            const rustig = Array.isArray(g.labRustig) && g.labRustig.some((x) => naamNorm.includes(medicijn_normalize(x)));
            medicijn_labKeysVoorRegel(rr).forEach((key) => {
                const def = MEDICIJN_LABWAARDEN[key];
                const w = labs[key];
                const chip = document.createElement('span');
                const oud = w && (Date.now() - w.datum.getTime()) > 396 * 86400000;
                chip.textContent = w ? `${def.label} ${w.tekst} ` : `${def.label} onbekend`;
                if (w) {
                    // Datum minder opvallend dan de waarde.
                    const datum = document.createElement('span');
                    datum.textContent = medicijn_maandJaar(w.datum);
                    datum.style.opacity = '0.5';
                    chip.appendChild(datum);
                }
                chip.title = w ? `${w.naam}: ${w.tekst}${w.eenheid ? ' ' + w.eenheid : ''} op ${w.datum.toLocaleDateString('nl-NL')}`
                    + (w.afwijkend ? ' (afwijkend volgens lab)' : '') + (oud ? ' — ouder dan 13 maanden' : '')
                    : `Geen ${def.label} gevonden in de metingen van deze patiënt`;
                const niveau = medicijn_labNiveau(key, w, rr.__biGroep, rustig);
                chip.style.cssText = 'font-size:11px;padding:0 6px;border-radius:8px;white-space:nowrap;'
                    + (niveau === 'oranje' ? 'background:#fff4e5;border:1px solid #f6ad55;color:#9c4221;font-weight:600;'
                        : niveau === 'geel' ? 'background:#fefcbf;border:1px solid #ecc94b;color:#744210;'
                            : 'background:#fff;border:1px solid #cbd5e0;color:#4a5568;');
                houder.appendChild(chip);
            });
            const badge = medicijn_ketenBadge(rr, labs);
            if (badge) houder.appendChild(badge);
            if (!houder.childNodes.length) return;
            // Binnen de naam: de regel is een (sub)grid, een extra kind zou alle cellen laten verschuiven.
            // Klik op een labeltje mag de voorschrijfgeschiedenis (klik op de naam) niet openen.
            houder.addEventListener('click', (e) => e.stopPropagation());
            naamMed.appendChild(houder);
        });
    }
}

// --- Praktijklocatie per patiënt (bolletje + filter op werkgroep) --------------------------------
// Patient.GetLocaties geeft per patiënt [{ Id, LocationName, LocationColor }], net als het bolletje
// rechtsboven in het dossier. Werkgroepen (opties, bv. "Plantage" en "Citadel + Prinsenhof") bundelen
// locaties. Patiënten zonder locatie, of alleen met locaties buiten elke groep (bv. Telefonisch),
// horen bij elke groep: niemand valt tussen wal en schip. Het filter verbergt recept-blokken en zet
// via de bridge show = false op Bricks' eigen recept-objecten, zodat "Alles goedkeuren/afkeuren" ze
// overslaat.

const MEDICIJN_LOC_CACHE = new Map(); // patientId → Promise<[{ naam, kleur }]>
const MEDICIJN_LOC_FILTER_CLASS = 'bi-locatie-filter';
const MEDICIJN_LOC_GEEN = '(geen locatie)';
// Standaard per computer (chrome.storage.local, ook te kiezen in de opties): 'alle' of de naam van een
// werkgroep. Een klik in de lijst geldt voor deze pagina; "Bewaar als standaard" schrijft hem weg.
const MEDICIJN_LOC_KEUZE = 'medicijnLocatieKeuze';
let medicijn_locKeuzeNu = null; // keuze op deze pagina (null = de standaard)

function medicijn_locKeuze() {
    return new Promise((resolve) => {
        try {
            chrome.storage.local.get(MEDICIJN_LOC_KEUZE, (d) => resolve((d && d[MEDICIJN_LOC_KEUZE]) || 'alle'));
        } catch (e) {
            resolve('alle');
        }
    });
}

function medicijn_bewaarLocKeuze(keuze) {
    try {
        chrome.storage.local.set({ [MEDICIJN_LOC_KEUZE]: keuze });
    } catch (e) { /* extensie herladen: keuze geldt alleen voor nu */ }
}

function medicijn_locSleutel(naam) {
    return medicijn_normalize(naam).trim().replace(/^locatie\s+/, '');
}

// "Plantage = Locatie Plantage" per regel; locaties met komma's, "Locatie " mag weg.
function medicijn_locatieGroepen(tekst) {
    return String(tekst || '').split('\n').map((regel) => {
        const m = regel.match(/^\s*([^=]+?)\s*=\s*(.+)$/);
        if (!m) return null;
        const locaties = m[2].split(',').map(medicijn_locSleutel).filter(Boolean);
        return locaties.length ? { naam: m[1], locaties } : null;
    }).filter(Boolean);
}

// Zoals Bricks zelf (LocationTags): het getal is 0xRRGGBB. Negatief/ongeldig → grijs.
function medicijn_tcolor(c) {
    const n = parseInt(c, 10);
    if (!Number.isFinite(n) || n < 0) return '#a0aec0';
    return '#' + (n & 0xffffff).toString(16).padStart(6, '0');
}

function medicijn_locatiesVoorPatient(patientId) {
    if (!MEDICIJN_LOC_CACHE.has(patientId)) {
        MEDICIJN_LOC_CACHE.set(patientId, (async () => {
            const rv = medicijn_rv(await window.bricksBridge.doApi('Patient', 'GetLocaties', { patientId }, true)) || [];
            return (Array.isArray(rv) ? rv : []).map((l) => ({
                naam: String(l.LocationName || l.Id || '').trim(),
                kleur: medicijn_tcolor(l.LocationColor)
            })).filter((l) => l.naam);
        })().catch((e) => {
            MEDICIJN_LOC_CACHE.delete(patientId);
            throw e;
        }));
    }
    return MEDICIJN_LOC_CACHE.get(patientId);
}

function medicijn_locKort(naam) {
    return naam.replace(/^Locatie\s+/i, '');
}

// Knoppen en aantallen komen uit de volledige API-lijst: Bricks haalt recepten met show === false
// helemaal uit de DOM (v-if), dus de DOM alleen zou een uitgezette locatie laten verdwijnen.
async function medicijn_toonLocaties(root, receptenDom, options) {
    if (!window.bricksBridge) return;
    const lijst = await window.bricksBridge.autorisatieRecepten();
    if (!Array.isArray(lijst) || !lijst.length) return;

    const perPatient = new Map(); // patientId → [{ naam, kleur }] (null = ophalen mislukt)
    await Promise.all([...new Set(lijst.map((x) => x.patientId).filter((id) => id > 0))].map(async (id) => {
        try {
            perPatient.set(id, await medicijn_locatiesVoorPatient(id));
        } catch (e) {
            perPatient.set(id, null);
        }
    }));
    const namenVan = (id) => {
        const l = perPatient.get(id);
        return !l ? [] : l.length ? l.map((x) => x.naam) : [MEDICIJN_LOC_GEEN];
    };

    const kleuren = new Map(); // locatienaam → kleur
    lijst.forEach((x) => (perPatient.get(x.patientId) || []).forEach((l) => kleuren.set(l.naam, l.kleur)));

    Array.from(receptenDom).forEach((recept, i) => {
        recept.querySelectorAll('.bi-med-loc').forEach((n) => n.remove());
        const patientId = medicijn_patientIdVoorRecept(recept, i, lijst);
        recept.__biPatientId = patientId;
        const locaties = patientId ? perPatient.get(patientId) : null;
        const naamEl = recept.querySelector('[title^="Open dossier"]');
        if (!naamEl || !locaties) return;
        const houder = document.createElement('span');
        houder.className = 'bi-med-loc';
        houder.style.cssText = 'display:inline-flex;gap:2px;margin-right:5px;vertical-align:middle;';
        (locaties.length ? locaties : [{ naam: MEDICIJN_LOC_GEEN, kleur: null }]).forEach((l) => {
            const dot = document.createElement('span');
            dot.title = l.kleur ? l.naam : 'Geen praktijklocatie bekend';
            dot.style.cssText = 'display:inline-block;width:10px;height:10px;border-radius:50%;'
                + (l.kleur ? `background:${l.kleur};border:1px solid rgba(255,255,255,0.9);`
                    : 'border:1px dashed rgba(255,255,255,0.9);');
            houder.appendChild(dot);
        });
        naamEl.insertBefore(houder, naamEl.firstChild);
    });

    medicijn_locatieFilter(root, lijst, namenVan, kleuren, options, await medicijn_locKeuze());
}

function medicijn_locatieFilter(root, lijst, namenVan, kleuren, options, opgeslagen) {
    const kop = medicijn_kopbalk(root);
    kop.querySelectorAll('.' + MEDICIJN_LOC_FILTER_CLASS).forEach((n) => n.remove());
    const groepen = medicijn_locatieGroepen(options.medicijnLocatieGroepen);
    if (!groepen.length || !lijst.length) return;

    const inGroep = (groep, sleutel) => groep.locaties.includes(sleutel);
    // Zichtbaar in groep: een van de locaties hoort bij de groep, of geen enkele locatie hoort bij
    // een groep (geen locatie, Telefonisch). Ophalen mislukt (geen namen) → altijd zichtbaar.
    const zichtbaarIn = (groep, patientId) => {
        const sleutels = namenVan(patientId).filter((n) => n !== MEDICIJN_LOC_GEEN).map(medicijn_locSleutel);
        const bekend = sleutels.filter((s) => groepen.some((g) => inGroep(g, s)));
        return !bekend.length || bekend.some((s) => inGroep(groep, s));
    };

    const bestaat = (k) => k === 'alle' || groepen.some((g) => g.naam === k);
    let standaard = bestaat(opgeslagen) ? opgeslagen : 'alle';
    let keuze = bestaat(medicijn_locKeuzeNu) ? medicijn_locKeuzeNu : standaard;

    const balk = document.createElement('div');
    balk.className = MEDICIJN_LOC_FILTER_CLASS;
    balk.style.cssText = 'font-size:12px;';
    const rij = document.createElement('div');
    rij.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;';
    const label = document.createElement('span');
    label.textContent = 'Locatie:';
    label.style.cssText = 'color:#4a5568;font-weight:600;';
    rij.appendChild(label);
    const segment = document.createElement('div');
    segment.style.cssText = 'display:inline-flex;border:1px solid #cbd5e0;border-radius:6px;overflow:hidden;background:#fff;';
    rij.appendChild(segment);
    // Afwijkend van de standaard: aanbieden om deze keuze te bewaren (bijna niemand opent de opties).
    const bewaar = document.createElement('button');
    bewaar.type = 'button';
    bewaar.style.cssText = 'border:0;background:none;padding:0;font-size:12px;color:#2c7a7b;cursor:pointer;text-decoration:underline;';
    bewaar.addEventListener('click', () => {
        medicijn_bewaarLocKeuze(keuze);
        standaard = keuze;
        werkBewaarBij(true);
    });
    rij.appendChild(bewaar);
    balk.appendChild(rij);
    const melding = document.createElement('div');
    melding.style.cssText = 'display:none;margin-top:6px;padding:4px 8px;border-radius:4px;background:#fff4e5;border:1px solid #f6ad55;color:#9c4221;';
    balk.appendChild(melding);

    const opties = [{ naam: 'alle', label: 'Alle', groep: null }]
        .concat(groepen.map((g) => ({ naam: g.naam, label: g.naam, groep: g })));
    const aantalIn = (o) => (o.groep ? lijst.filter((x) => zichtbaarIn(o.groep, x.patientId)).length : lijst.length);

    const pasToe = () => {
        const actief = opties.find((o) => o.naam === keuze) || opties[0];
        const verborgenPatient = (id) => !!actief.groep && !zichtbaarIn(actief.groep, id);
        const ids = [...new Set(lijst.map((x) => x.patientId).filter((id) => id > 0 && verborgenPatient(id)))];
        const verborgen = lijst.filter((x) => verborgenPatient(x.patientId)).length;
        // Direct zichtbaar effect; Bricks' eigen hertekening (v-if op show) volgt via de bridge.
        root.querySelectorAll('.rapport44-recept').forEach((r) => {
            r.style.display = r.__biPatientId && verborgenPatient(r.__biPatientId) ? 'none' : '';
        });
        segment.querySelectorAll('button').forEach((b) => {
            const aan = b.dataset.keuze === actief.naam;
            b.style.background = aan ? '#2c7a7b' : '#fff';
            b.style.color = aan ? '#fff' : '#2d3748';
            b.style.fontWeight = aan ? '600' : '400';
        });
        melding.textContent = '';
        melding.style.display = verborgen ? '' : 'none';
        if (verborgen) {
            melding.appendChild(document.createTextNode(
                `Je ziet alleen ${actief.label} — ${verborgen} recept${verborgen === 1 ? '' : 'en'} van andere locaties verborgen · `));
            const alles = document.createElement('a');
            alles.href = '#';
            alles.textContent = 'Toon alles';
            alles.style.cssText = 'color:#9c4221;font-weight:600;text-decoration:underline;';
            alles.addEventListener('click', (e) => {
                e.preventDefault();
                kies('alle');
            });
            melding.appendChild(alles);
        }
        root.__biLocVerborgen = verborgen;
        root.__biLocIds = ids;
        return medicijn_syncVerborgen(root, true); // de bridge hertekent alleen als er voor Bricks iets verandert
    };
    const werkBewaarBij = (netBewaard) => {
        bewaar.style.display = keuze !== standaard || netBewaard ? '' : 'none';
        bewaar.disabled = !!netBewaard;
        bewaar.textContent = netBewaard ? '✓ bewaard als standaard' : 'Bewaar als standaard';
        bewaar.style.textDecoration = netBewaard ? 'none' : 'underline';
        bewaar.title = netBewaard ? '' : 'Voortaan op deze computer met deze keuze beginnen (ook te wijzigen in de instellingen)';
    };
    const kies = (naam) => {
        keuze = naam;
        medicijn_locKeuzeNu = naam;
        pasToe();
        werkBewaarBij(false);
    };

    opties.forEach((o, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.keuze = o.naam;
        b.style.cssText = 'display:inline-flex;align-items:center;gap:4px;border:0;padding:2px 10px;cursor:pointer;font-size:12px;'
            + (i ? 'border-left:1px solid #cbd5e0;' : '');
        if (o.groep) {
            // Bolletjes in de kleuren van de locaties in deze groep (voor zover in de lijst aanwezig).
            o.groep.locaties.forEach((s) => {
                const kleur = [...kleuren.entries()].find(([naam]) => medicijn_locSleutel(naam) === s);
                if (!kleur) return;
                const dot = document.createElement('span');
                dot.style.cssText = `display:inline-block;width:8px;height:8px;border-radius:50%;background:${kleur[1]};`;
                b.appendChild(dot);
            });
            b.title = 'Toon recepten van deze locaties, plus patiënten zonder (vaste) locatie';
        }
        b.appendChild(document.createTextNode(`${o.label} (${aantalIn(o)})`));
        b.addEventListener('click', () => kies(o.naam));
        segment.appendChild(b);
    });

    kop.insertBefore(balk, kop.firstChild); // kopbalk blijft staan, ook als alles verborgen is
    pasToe();
    werkBewaarBij(false);
    medicijn_bewaakAllesKnoppen();
}

// Patiënten van verborgen recepten doorgeven aan de bridge: hun show is dan false in Bricks' model,
// ook als Bricks zijn eigen filter opnieuw uitrekent. herteken: Bricks de lijst laten vernieuwen.
// Resultaat: true als het gelukt is; root.__biLocSync bewaart de laatste poging.
function medicijn_syncVerborgen(root, herteken) {
    const ids = root.__biLocIds || [];
    // Bricks' zoekveld boven de lijst ("Zoek"), zodat hertekenen de zoektekst niet wist.
    let zoekveld = null;
    for (let el = root.parentElement; el && !zoekveld; el = el.parentElement) {
        zoekveld = el.querySelector('input[placeholder="Zoek"], input[placeholder*="Zoek naar patiënt of voorschrijver"]');
    }
    root.__biLocSync = window.bricksBridge.autorisatieVerberg(ids, herteken ? (zoekveld ? zoekveld.value : '') : null)
        .then(() => true, (e) => {
            console.warn('Locatiefilter: verbergen in Bricks mislukt', e);
            return false;
        });
    return root.__biLocSync;
}

// Vóór Bricks' "Alles goedkeuren/afkeuren": eerst de show-vlaggen opnieuw zetten (Bricks' eigen
// zoek-/waarschuwingsfilter kan ze intussen overschreven hebben), dan de klik alsnog doorgeven.
// Lukt dat niet, dan waarschuwen dat ook verborgen recepten meegaan.
function medicijn_bewaakAllesKnoppen() {
    document.querySelectorAll('button').forEach((btn) => {
        const t = (btn.textContent || '').trim();
        if (!/^Alles (goedkeuren|afkeuren)$/i.test(t) || btn.__biLocBewaakt) return;
        btn.__biLocBewaakt = true;
        btn.addEventListener('click', (e) => {
            if (btn.__biDoorlaten) return;
            const root = medicijn_findRapportRoot();
            if (!root || !root.__biLocVerborgen) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            medicijn_syncVerborgen(root, false).then((ok) => {
                if (!ok && !window.confirm(`Let op: het locatiefilter kon de verborgen recepten niet uitsluiten.\n\n`
                    + `"${t}" geldt daardoor ook voor de ${root.__biLocVerborgen} verborgen recept(en). Doorgaan?`)) return;
                btn.__biDoorlaten = true;
                try {
                    btn.click();
                } finally {
                    btn.__biDoorlaten = false;
                }
            });
        }, true);
    });
}

function medicijn_scheduleMarkeringen(delayMs) {
    const wait = delayMs != null ? delayMs : 200;
    clearTimeout(medicijn_scheduleMarkeringen._timer);
    medicijn_scheduleMarkeringen._timer = setTimeout(() => medicijn_markeringen(), wait);
}

function addToonResultaatListener() {
    const buttons = document.querySelectorAll('button');
    let toonResultaatBtn = null;
    buttons.forEach((button) => {
        // Breder dan oude .autorisatieview.controls .area-rapportselectie
        if (button.textContent && button.textContent.includes('Toon resultaat')) {
            toonResultaatBtn = button;
        }
    });

    if (toonResultaatBtn && !toonResultaatBtn.hasAttribute('data-medicijn-listener')) {
        console.log('Toon resultaat knop gevonden, voeg listener toe');
        toonResultaatBtn.setAttribute('data-medicijn-listener', 'true');
        toonResultaatBtn.addEventListener('click', function () {
            console.log('Toon resultaat knop geklikt, plan medicijn markeringen');
            medicijn_scheduleMarkeringen(400);
            medicijn_scheduleMarkeringen(1200);
        });
    }
}

// Observer: knop + wanneer receptregels in de DOM komen/wijzigen
const toonResultaat_observer = new MutationObserver((mutations) => {
    addToonResultaatListener();
    const relevant = mutations.some((m) => {
        const nodes = []
            .concat(Array.from(m.addedNodes || []))
            .concat(Array.from(m.removedNodes || []));
        return nodes.some((n) => {
            if (!n || n.nodeType !== 1) return false;
            const el = n;
            return (
                (el.classList && (
                    el.classList.contains('rapport44-recept') ||
                    el.classList.contains('rapport44-recept-regel') ||
                    el.classList.contains('rapport-nothtml-content-scroll')
                )) ||
                (el.querySelector && el.querySelector('.rapport44-recept-regel, .rapport44-recept'))
            );
        });
    });
    if (relevant) medicijn_scheduleMarkeringen(250);
});

toonResultaat_observer.observe(document.body, {
    childList: true,
    subtree: true
});

addToonResultaatListener();
medicijn_scheduleMarkeringen(500);

///////////////////////////////// ZORGDOMEIN CUSTOM //////////////////////////////////////////////////////////////

// Snelkoppelingen wonen in de losse extensie Zorgdomein Infused (sinds v2.3);
// de background vraagt ze daar op. Korte cache: het contextmenu opent vaak.
let zorgdomein_linksCache = null;
let zorgdomein_linksCacheTs = 0;

function zorgdomein_getLinks(callback) {
    if (zorgdomein_linksCache && Date.now() - zorgdomein_linksCacheTs < 10000) {
        callback(zorgdomein_linksCache);
        return;
    }
    chrome.runtime.sendMessage({ type: 'zorgdomein.getLinks' }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
            console.log('Zorgdomein Infused niet bereikbaar:', chrome.runtime.lastError || resp);
            callback([]);
            return;
        }
        zorgdomein_linksCache = resp.links || [];
        zorgdomein_linksCacheTs = Date.now();
        callback(zorgdomein_linksCache);
    });
}

function zorgdomein_addLabformOption() {
    const contextMenuVars = document.querySelector('.contextmenuvars');
    if (!contextMenuVars) return;
    
    const zorgdomeinItem = contextMenuVars.querySelector('.context-menu-item[title="ZorgDomein"]');
    if (!zorgdomeinItem) return;
    
    // Check if custom options already exist (or are being fetched) to prevent infinite loop
    const existingCustomOptions = contextMenuVars.querySelectorAll('.context-menu-item[data-custom-zorgdomein="true"]');
    if (existingCustomOptions.length > 0) return; // Already added, skip
    if (zorgdomeinItem.dataset.infusedLoading === '1') return;
    zorgdomeinItem.dataset.infusedLoading = '1';
    
    zorgdomein_getLinks((zorgdomeinLinks) => {
        delete zorgdomeinItem.dataset.infusedLoading;
        if (!zorgdomeinItem.isConnected) return;
        if (contextMenuVars.querySelector('.context-menu-item[data-custom-zorgdomein="true"]')) return;
        
        // Reverse the array so items appear in correct order when inserted
        zorgdomeinLinks.slice().reverse().forEach((link, index) => {
            if (!link.name) return; // Skip if no name
            
            // Create option item
            const optionItem = document.createElement('li');
            optionItem.setAttribute('data-v-7d356a63', '');
            optionItem.className = 'context-menu-item';
            optionItem.title = link.name;
            optionItem.setAttribute('data-custom-zorgdomein', 'true');
            optionItem.setAttribute('data-link-index', index);
            
            const optionCaption = document.createElement('div');
            optionCaption.setAttribute('data-v-7d356a63', '');
            optionCaption.className = 'caption';
            optionCaption.style.display = 'flex';
            optionCaption.style.justifyContent = 'space-between';
            optionCaption.style.alignItems = 'center';
            optionCaption.style.width = '100%';
            
            const optionText = document.createElement('span');
            optionText.textContent = `• ${link.name}`;
            optionText.style.fontSize = '0.9em';
            
            // Add episodelijst indicator if needed
            // if (link.episodelijstNodig) {
            //     const episodelijstSpan = document.createElement('span');
            //     episodelijstSpan.innerHTML = ' ⚕️';
            //     episodelijstSpan.style.fontSize = '0.8em';
            //     episodelijstSpan.title = 'Episodelijst nodig';
            //     optionText.appendChild(episodelijstSpan);
            // }
            
            // Add settings button
            const settingsSpan = document.createElement('span');
            settingsSpan.innerHTML = '⚙️';
            settingsSpan.style.cursor = 'pointer';
            settingsSpan.style.fontSize = '12px';
            settingsSpan.title = `${link.name} instellingen`;
            settingsSpan.addEventListener('click', (e) => {
                e.stopPropagation(); // Prevent triggering the parent li click
                console.log(`${link.name} settings clicked`);
                
                // Snelkoppelingen worden beheerd in Zorgdomein Infused
                chrome.runtime.sendMessage({ type: 'zorgdomein.openOptions' });
            });
            
            optionCaption.appendChild(optionText);
            optionCaption.appendChild(settingsSpan);
            optionItem.appendChild(optionCaption);
            
            // Add after ZorgDomein item
            const ul = zorgdomeinItem.parentNode;
            ul.insertBefore(optionItem, zorgdomeinItem.nextSibling);
            
            // Add click handler — always bind to ACTIVE patient (multi-dossier safe)
            optionItem.addEventListener('click', async () => {
                // Zorgdomein Infused opent dit formulier zodra ZorgDomein na de SSO-start op het dashboard landt
                await new Promise((resolve) => {
                    chrome.runtime.sendMessage({ type: 'zorgdomein.setPendingLink', link: link.link }, (resp) => {
                        console.log('Pending link doorgegeven aan Zorgdomein Infused:', link.link, resp || chrome.runtime.lastError);
                        resolve();
                    });
                });

                // Direct API for the active consult — never querySelectorAll the first
                // "Nieuwe verwijzing maken" (that hits the first open patient in the DOM).
                if (window.bricksBridge) {
                    try {
                        const ctx = await window.bricksBridge.getActiveContext();
                        console.log('ZorgDomein shortcut for active context:', ctx);
                        if (!(ctx && ctx.patientId > 0)) {
                            console.warn('Geen actieve patiënt in URL/context; ZorgDomein afgebroken');
                            return;
                        }
                        const result = await window.bricksBridge.startZorgdomeinVerwijzing({
                            patientId: ctx.patientId,
                            contactId: ctx.contactId,
                            episodelijstNodig: !!link.episodelijstNodig
                        });
                        console.log('ZorgDomein bridge result:', result);
                        return;
                    } catch (err) {
                        console.warn('ZorgDomein bridge mislukt, DOM fallback (scoped):', err);
                    }
                }

                zorgdomein_startViaDomFallback(link, contextMenuVars);
            });
        });
    });
}

/**
 * Last-resort ZorgDomein start. Prefer bridge API.
 * Scopes button search to the active consult panel when possible to avoid
 * starting a verwijzing for the wrong open patient.
 */
function zorgdomein_startViaDomFallback(link, contextMenuVars) {
    const patientId = (function () {
        const m = (window.location.pathname || '').match(/\/s\/consult\/(\d+)/i)
            || (window.location.pathname || '').match(/\/consult\/(\d+)/i);
        return m ? m[1] : null;
    })();

    const zorgdomeinButton = contextMenuVars.querySelector('.context-menu-item[title="ZorgDomein"]');
    if (!zorgdomeinButton) {
        console.log('ZorgDomein button not found');
        return;
    }
    zorgdomeinButton.click();
    console.log('ZorgDomein button clicked (DOM fallback)');

    setTimeout(() => {
        let root = document;
        if (patientId) {
            // Prefer the consult shell that matches the active patient route.
            const candidates = Array.from(document.querySelectorAll('[class*="consult"], .sidebar-content, .layout-content, main'));
            const scoped = candidates.find((el) =>
                el.querySelector && el.querySelector(`a[href*="/consult/${patientId}"], [href*="/s/consult/${patientId}"]`)
            );
            if (scoped) root = scoped;
        }

        const buttons = root.querySelectorAll
            ? root.querySelectorAll('.widget-content.widget-hpadding.overflow-tetra button')
            : document.querySelectorAll('.widget-content.widget-hpadding.overflow-tetra button');
        const nieuweVerwijzingButton = Array.from(buttons).find((btn) =>
            btn.textContent.includes('Nieuwe verwijzing maken')
        );
        if (!nieuweVerwijzingButton) {
            console.log('Nieuwe verwijzing maken button not found');
            return;
        }
        nieuweVerwijzingButton.click();
        console.log('Nieuwe verwijzing maken button clicked (DOM fallback)');

        if (!link.episodelijstNodig) {
            setTimeout(() => {
                const modalButtons = document.querySelectorAll('#modalDialogs .modal-footer button');
                const doorgaanBtn = Array.from(modalButtons).find((btn) =>
                    btn.textContent.includes('Doorgaan')
                );
                if (doorgaanBtn) {
                    doorgaanBtn.click();
                    console.log('Doorgaan button clicked');
                } else {
                    console.log('No Doorgaan button found - modal probably not shown');
                }
            }, 300);
        } else {
            console.log('Episodelijst nodig - skipping Doorgaan button click');
        }
    }, 200);
}

// Observer for context menu changes
const zorgdomein_observer = new MutationObserver(() => {
    // Only run if zorgdomeinSnelkoppelingen option is enabled
    loadGlobalOptions((options) => {
        if (options.zorgdomeinSnelkoppelingen !== false) {
            zorgdomein_addLabformOption();
        }
    });
});

zorgdomein_observer.observe(document.body, { childList: true, subtree: true });

// Detecteer en sla klantnummer op bij het laden van de pagina
detectAndSaveKlantnummer();





