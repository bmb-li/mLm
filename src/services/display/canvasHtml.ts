/* 画板页面（内联 HTML，避免依赖 gitignored 的 assets/ 目录） */
export const CANVAS_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
    <style>
      html, body { margin: 0; padding: 0; background: #ffffff; height: 100%; overflow: hidden; }
      #stage { position: absolute; inset: 0; }
      #board { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; display: block; background: #fff; }
      #overlay {
        position: absolute; inset: 0; display: none; overflow: auto;
        background: #ffffff; color: #111; font-family: sans-serif; font-size: 15px;
        padding: 16px; box-sizing: border-box; -webkit-overflow-scrolling: touch;
      }
      #overlay img { max-width: 100%; height: auto; }
      #overlay pre { white-space: pre-wrap; word-break: break-word; }
      #bar {
        position: absolute; left: 0; right: 0; top: 0; display: flex; align-items: center;
        gap: 8px; padding: 8px 10px; background: rgba(20,20,20,0.72); color: #fff;
        font-family: sans-serif; font-size: 12px; z-index: 10; flex-wrap: wrap;
      }
      .swatch {
        width: 22px; height: 22px; border-radius: 11px; border: 2px solid rgba(255,255,255,0.6);
        box-sizing: border-box;
      }
      .swatch.active { border-color: #22c55e; transform: scale(1.12); }
      .btn {
        border: 1px solid rgba(255,255,255,0.35); border-radius: 8px; padding: 4px 10px;
        background: transparent; color: #fff; font-size: 12px;
      }
      #hint { margin-left: auto; opacity: 0.75; }
    </style>
  </head>
  <body>
    <div id="stage">
      <canvas id="board" width="1000" height="1600"></canvas>
      <div id="overlay"></div>
      <div id="bar">
        <button class="btn" id="clearBtn">清空</button>
        <span id="swatches"></span>
        <button class="btn" id="sizeBtn">笔宽 6</button>
        <span id="hint">逻辑坐标 1000×1600</span>
      </div>
    </div>
    <script>
      (function () {
        var W = 1000, H = 1600;
        var canvas = document.getElementById('board');
        var ctx = canvas.getContext('2d');
        var overlay = document.getElementById('overlay');
        var bar = document.getElementById('bar');
        var color = '#111111';
        var width = 6;
        var widths = [3, 6, 12, 24];
        var widthIndex = 1;
        var drawing = false;
        var points = [];

        function post(payload) {
          if (window.ReactNativeWebView) {
            window.ReactNativeWebView.postMessage(JSON.stringify(payload));
          }
        }

        function fillBackground() {
          ctx.save();
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, W, H);
          ctx.restore();
        }

        fillBackground();

        var colors = ['#111111', '#e53935', '#1e88e5', '#43a047', '#fb8c00', '#ffffff'];
        var swatchBox = document.getElementById('swatches');
        colors.forEach(function (c) {
          var s = document.createElement('button');
          s.className = 'swatch';
          s.style.background = c;
          if (c === color) s.className += ' active';
          s.addEventListener('click', function () {
            color = c;
            Array.prototype.forEach.call(swatchBox.children, function (el) { el.className = 'swatch'; });
            s.className = 'swatch active';
          });
          swatchBox.appendChild(s);
        });
        document.getElementById('sizeBtn').addEventListener('click', function (e) {
          widthIndex = (widthIndex + 1) % widths.length;
          width = widths[widthIndex];
          e.target.textContent = '笔宽 ' + width;
        });
        document.getElementById('clearBtn').addEventListener('click', function () {
          applyClear();
          post({ type: 'drawn', cmd: { op: 'clear' } });
        });

        function mapPoint(ev) {
          var r = canvas.getBoundingClientRect();
          var x = ((ev.clientX - r.left) / r.width) * W;
          var y = ((ev.clientY - r.top) / r.height) * H;
          return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
        }

        function strokePath(pts, strokeColor, w) {
          if (!pts || !pts.length) return;
          ctx.save();
          ctx.strokeStyle = strokeColor || '#111111';
          ctx.fillStyle = strokeColor || '#111111';
          ctx.lineWidth = w || 6;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          if (pts.length === 1) {
            ctx.beginPath();
            ctx.arc(pts[0][0], pts[0][1], (w || 6) / 2, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
            ctx.stroke();
          }
          ctx.restore();
        }

        canvas.addEventListener('pointerdown', function (ev) {
          if (ev.button !== undefined && ev.button !== 0) return;
          drawing = true;
          points = [mapPoint(ev)];
          canvas.setPointerCapture(ev.pointerId);
          strokePath(points, color, width);
          ev.preventDefault();
        });
        canvas.addEventListener('pointermove', function (ev) {
          if (!drawing) return;
          var p = mapPoint(ev);
          var last = points[points.length - 1];
          points.push(p);
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(last[0], last[1]);
          ctx.lineTo(p[0], p[1]);
          ctx.stroke();
          ctx.restore();
          ev.preventDefault();
        });
        function endStroke(ev) {
          if (!drawing) return;
          drawing = false;
          try { canvas.releasePointerCapture(ev.pointerId); } catch (e) {}
          post({ type: 'drawn', cmd: { op: 'stroke', points: points, color: color, width: width } });
          points = [];
          ev.preventDefault();
        }
        canvas.addEventListener('pointerup', endStroke);
        canvas.addEventListener('pointercancel', endStroke);

        function applyClear() {
          fillBackground();
          overlay.style.display = 'none';
          overlay.innerHTML = '';
        }

        function drawCommand(cmd) {
          if (!cmd || typeof cmd !== 'object') return;
          var c = cmd.color || '#111111';
          var w = cmd.width || 6;
          switch (cmd.op) {
            case 'clear':
              applyClear();
              break;
            case 'stroke':
            case 'path':
              strokePath(cmd.points || [], c, w);
              break;
            case 'line':
              ctx.save();
              ctx.strokeStyle = c;
              ctx.lineWidth = w;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(cmd.x1 || 0, cmd.y1 || 0);
              ctx.lineTo(cmd.x2 || 0, cmd.y2 || 0);
              ctx.stroke();
              ctx.restore();
              break;
            case 'rect':
              ctx.save();
              ctx.strokeStyle = c;
              ctx.fillStyle = c;
              ctx.lineWidth = w;
              if (cmd.fill) ctx.fillRect(cmd.x || 0, cmd.y || 0, cmd.w || 0, cmd.h || 0);
              else ctx.strokeRect(cmd.x || 0, cmd.y || 0, cmd.w || 0, cmd.h || 0);
              ctx.restore();
              break;
            case 'circle':
              ctx.save();
              ctx.strokeStyle = c;
              ctx.fillStyle = c;
              ctx.lineWidth = w;
              ctx.beginPath();
              ctx.arc(cmd.cx || 0, cmd.cy || 0, Math.max(0, cmd.r || 0), 0, Math.PI * 2);
              if (cmd.fill) ctx.fill();
              else ctx.stroke();
              ctx.restore();
              break;
            case 'text': {
              var size = cmd.size || 48;
              ctx.save();
              ctx.fillStyle = c;
              ctx.font = (cmd.bold ? 'bold ' : '') + size + 'px sans-serif';
              ctx.textBaseline = 'top';
              String(cmd.text || '').split('\\n').forEach(function (line, i) {
                ctx.fillText(line, cmd.x || 0, (cmd.y || 0) + i * size * 1.25);
              });
              ctx.restore();
              break;
            }
            case 'image': {
              if (!cmd.url) break;
              var img = new Image();
              img.onload = function () {
                try {
                  var dw = cmd.w || img.width || W;
                  var dh = cmd.h || img.height || H;
                  ctx.drawImage(img, cmd.x || 0, cmd.y || 0, dw, dh);
                } catch (e) {}
              };
              img.onerror = function () { post({ type: 'error', message: 'image load failed' }); };
              img.src = cmd.url;
              break;
            }
            case 'html':
              overlay.innerHTML = String(cmd.html || '');
              if (cmd.background) overlay.style.background = cmd.background;
              if (cmd.color) overlay.style.color = cmd.color;
              overlay.style.display = 'block';
              overlay.scrollTop = 0;
              break;
            case 'scroll':
              overlay.scrollTop = cmd.y || 0;
              break;
            default:
              post({ type: 'error', message: 'unknown canvas op: ' + cmd.op });
          }
        }

        // Called from React Native (history replay + live commands from the agent).
        window.mlmCanvasCommand = function (cmd) {
          try {
            if (typeof cmd === 'string') cmd = JSON.parse(cmd);
            drawCommand(cmd);
          } catch (e) {
            post({ type: 'error', message: String(e) });
          }
        };
        window.mlmCanvasClear = applyClear;

        post({ type: 'ready' });
      })();
    </script>
  </body>
</html>
`
