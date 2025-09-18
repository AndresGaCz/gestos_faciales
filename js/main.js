// Obtener los elementos del DOM
const videoElement = document.getElementById('webcam');
const canvasElement = document.getElementById('output_canvas');
const canvasCtx = canvasElement.getContext('2d');
const blinkCounterElement = document.querySelector('#blink-counter p');
const mouthCounterElement = document.querySelector('#mouth-counter p');
const eyebrowCounterElement = document.querySelector('#eyebrow-counter p');

// =================================================================================
// CORRECCIÓN: Definiciones de los índices de MediaPipe que faltaban
// Estos son los conjuntos de puntos que forman cada rasgo facial.
// =================================================================================
const { FACEMESH_TESSELATION, FACEMESH_RIGHT_EYE, FACEMESH_RIGHT_EYEBROW, FACEMESH_LEFT_EYE, FACEMESH_LEFT_EYEBROW, FACEMESH_FACE_OVAL, FACEMESH_LIPS } = window;

// Contadores y estados
let blinkCount = 0;
let mouthOpenCount = 0;
let eyebrowCount = 0;
let mouthOpen = false;
let eyesClosed = false;
let eyebrowsRaised = false;

// Umbrales de detección
const EYE_AR_THRESH = 0.23;      // Umbral para considerar un ojo cerrado. Más bajo = necesitas cerrar más los ojos.
const MOUTH_AR_THRESH = 0.65;    // Umbral para boca abierta. Más alto = necesitas abrir más la boca.
// Nuevo umbral para cejas: la diferencia absoluta en Y (vertical)
const EYEBROW_Y_DIFF_THRESH = 0.02; // Aumentar este valor si es demasiado sensible, disminuir si no detecta

// Variables para la calibración de cejas
let frameCount = 0;
const CALIBRATION_FRAMES = 60; // Calibra durante los primeros 60 frames (aprox 2 segundos a 30fps)
let neutralLeftEyebrowY = 0;
let neutralRightEyebrowY = 0;

// Función para calcular la distancia euclidiana entre dos puntos 2D
function euclideanDist(p1, p2) {
    const x = p2.x - p1.x;
    const y = p2.y - p1.y;
    return Math.sqrt(x * x + y * y);
}

// Función para calcular el "Eye Aspect Ratio" (EAR) y detectar parpadeos
function getEAR(landmarks) {
    // Puntos verticales del ojo (ej. para ojo izquierdo)
    const p1_v = landmarks[159]; // Superior central
    const p2_v = landmarks[145]; // Inferior central
    // Puntos horizontales del ojo (ej. para ojo izquierdo)
    const p1_h = landmarks[33];  // Esquina izquierda
    const p2_h = landmarks[133]; // Esquina derecha

    const verticalDist = euclideanDist(p1_v, p2_v);
    const horizontalDist = euclideanDist(p1_h, p2_h);

    const ear = verticalDist / horizontalDist; // Simplificado EAR
    return ear;
}

// Función para calcular la apertura de la boca
function getMouthAR(landmarks) {
    const p1 = landmarks[13]; // Labio superior interior
    const p2 = landmarks[14]; // Labio inferior interior
    const p3 = landmarks[61]; // Comisura izquierda
    const p4 = landmarks[291]; // Comisura derecha

    const verticalDist = euclideanDist(p1, p2);
    const horizontalDist = euclideanDist(p3, p4);

    return verticalDist / horizontalDist;
}

// Función para detectar el arqueo de cejas (usando cambio en la posición Y)
function getEyebrowYPosition(landmarks) {
    // Usamos el punto superior de la ceja y el punto superior del ojo como referencia
    // El punto 159 (ojo izquierdo superior) o 386 (ojo derecho superior) son buenos anclajes.
    // Usaremos el punto medio de la ceja superior (105 para izquierda, 334 para derecha)
    
    // Y normalizada de la ceja izquierda relativa al ojo izquierdo
    const leftEyebrowY = landmarks[105].y;
    const leftEyeUpperY = landmarks[159].y;
    const relativeLeftY = leftEyebrowY - leftEyeUpperY;

    // Y normalizada de la ceja derecha relativa al ojo derecho
    const rightEyebrowY = landmarks[334].y;
    const rightEyeUpperY = landmarks[386].y;
    const relativeRightY = rightEyebrowY - rightEyeUpperY;

    return {
        left: relativeLeftY,
        right: relativeRightY
    };
}


// Función principal que se ejecuta con cada frame del video
function onResults(results) {
    canvasElement.width = videoElement.videoWidth;
    canvasElement.height = videoElement.videoHeight;

    canvasCtx.save();
    canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);

    if (results.multiFaceLandmarks && results.multiFaceLandmarks.length > 0) {
        const landmarks = results.multiFaceLandmarks[0];

        // Dibuja la malla facial y los rasgos clave
        if (typeof drawConnectors !== 'undefined') {
            drawConnectors(canvasCtx, landmarks, FACEMESH_TESSELATION, { color: '#C0C0C070', lineWidth: 1 });
            // ¡CORREGIDO: VUELVEN LOS COLORES DE LOS OJOS!
            drawConnectors(canvasCtx, landmarks, FACEMESH_RIGHT_EYE, { color: '#FF3030' }); // Ojo derecho (rojo)
            drawConnectors(canvasCtx, landmarks, FACEMESH_LEFT_EYE, { color: '#30FF30' });  // Ojo izquierdo (verde)
            drawConnectors(canvasCtx, landmarks, FACEMESH_LIPS, { color: '#E0E0E0' });
            drawConnectors(canvasCtx, landmarks, FACEMESH_LEFT_EYEBROW, { color: '#4682B4' });
            drawConnectors(canvasCtx, landmarks, FACEMESH_RIGHT_EYEBROW, { color: '#4682B4' });
        }
        
        // --- Lógica de Detección ---

        // 1. Detección de parpadeo
        const leftEAR = getEAR(landmarks);
        const rightEAR = getEAR(landmarks); 
        const avgEAR = (leftEAR + rightEAR) / 2.0;
        
        if (avgEAR < EYE_AR_THRESH) {
            if (!eyesClosed) {
                blinkCount++;
                blinkCounterElement.textContent = blinkCount;
            }
            eyesClosed = true;
        } else {
            eyesClosed = false;
        }

        // 2. Detección de boca abierta
        const mouthAR = getMouthAR(landmarks);
        if (mouthAR > MOUTH_AR_THRESH) {
            if (!mouthOpen) {
                mouthOpenCount++;
                mouthCounterElement.textContent = mouthOpenCount;
            }
            mouthOpen = true;
        } else {
            mouthOpen = false;
        }
        
        // 3. Detección de cejas arqueadas (con calibración mejorada)
        frameCount++;
        const currentEyebrowPos = getEyebrowYPosition(landmarks);
        
        // Fase de calibración
        if (frameCount <= CALIBRATION_FRAMES) {
            // Promedio móvil para establecer la posición Y neutral de las cejas
            neutralLeftEyebrowY = (neutralLeftEyebrowY * (frameCount - 1) + currentEyebrowPos.left) / frameCount;
            neutralRightEyebrowY = (neutralRightEyebrowY * (frameCount - 1) + currentEyebrowPos.right) / frameCount;
            
            // Opcional: Mostrar mensaje de calibración
            if (frameCount === CALIBRATION_FRAMES) {
                console.log("Calibración de cejas completa. Posición normal:", { neutralLeftEyebrowY, neutralRightEyebrowY });
            }
        } 
        // Fase de detección
        else {
            // Calcular la diferencia en la posición Y (vertical) respecto a la neutral
            const diffLeftY = neutralLeftEyebrowY - currentEyebrowPos.left; // Ceja sube -> Y_actual disminuye -> diff_Y positiva
            const diffRightY = neutralRightEyebrowY - currentEyebrowPos.right;
            
            // Si la ceja se mueve hacia arriba (diff_Y es positiva y mayor que el umbral)
            if (diffLeftY > EYEBROW_Y_DIFF_THRESH || diffRightY > EYEBROW_Y_DIFF_THRESH) {
                if (!eyebrowsRaised) {
                    eyebrowCount++;
                    eyebrowCounterElement.textContent = eyebrowCount;
                }
                eyebrowsRaised = true;
            } else {
                eyebrowsRaised = false;
            }
        }
    }
    canvasCtx.restore();
}

// Configuración de MediaPipe Face Mesh
const faceMesh = new FaceMesh({
    locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${file}`
});

faceMesh.setOptions({
    maxNumFaces: 1,
    refineLandmarks: true, // ¡IMPORTANTE para obtener los landmarks de labios, ojos y cejas!
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5
});

faceMesh.onResults(onResults);

// Configuración de la cámara
const camera = new Camera(videoElement, {
    onFrame: async () => {
        await faceMesh.send({ image: videoElement });
    },
    width: 640,
    height: 480
});
camera.start();