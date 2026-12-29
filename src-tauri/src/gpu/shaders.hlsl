// 每個片段畫一個長方形：色彩 → 裁切 → 遮罩 → 鏡像和旋轉 → 縮放 → 位置。
// 結果是預乘透明度的 16-bit 浮點數，由下往上疊放，最後才轉成 8-bit。

// 要和 gpu.rs 的 LayerConstants 一致
cbuffer Layer : register(b0)
{
    // 長方形在畫面上的左、上、右、下（NDC）
    float4 rect;
    // 左上、右上、左下、右下在裁切後的畫面裡的位置（0~1），鏡像和旋轉就是改變它們
    float4 cornersTop;
    float4 cornersBottom;
    // 裁切的範圍：左、上、寬、高（材質座標），以及取樣時不能超出的範圍
    float4 crop;
    float4 bounds;
    // 一個輸出像素涵蓋的範圍（材質座標），以及每個方向取樣幾次
    float2 footprint;
    float2 taps;
    // YUV → RGB
    float4 toRed;
    float4 toGreen;
    float4 toBlue;
    float2 chromaShift;
    // 0：RGBA，1：Y + UV，2：Y + U + V
    float sourceKind;
    // LUT 每邊幾格，0 代表沒有 LUT
    float lutSize;
    float lutStrength;
    float exposure;
    float contrast;
    float saturation;
    float4 balance;
    // 遮罩：0 無、1 圓形、2 矩形、3 星形、4 愛心
    float maskShape;
    float maskFeather;
    float maskRadius;
    float maskPadding;
    float2 maskCenter;
    float2 maskSize;
    // cos、sin
    float2 maskRotation;
    // 裁切後的畫面大小，和遮罩使用相同的單位
    float2 clipSize;
    float4 starPoints[10];
};

Texture2D plane0 : register(t0);
Texture2D plane1 : register(t1);
Texture2D plane2 : register(t2);
Texture3D<float4> lut : register(t3);
SamplerState linearClamp : register(s0);

struct Corner
{
    float4 position : SV_Position;
    float2 uv : TEXCOORD0;
};

Corner LayerVertex(uint id : SV_VertexID)
{
    Corner corner;
    float2 at = float2(id & 1, id >> 1);
    corner.position = float4(lerp(rect.xy, rect.zw, at), 0, 1);
    float4 row = id < 2 ? cornersTop : cornersBottom;
    corner.uv = (id & 1) ? row.zw : row.xy;
    return corner;
}

float4 SampleSource(float2 uv)
{
    uv = clamp(uv, bounds.xy, bounds.zw);
    if (sourceKind == 0) return plane0.SampleLevel(linearClamp, uv, 0);
    float3 yuv;
    yuv.x = plane0.SampleLevel(linearClamp, uv, 0).r;
    float2 at = uv + chromaShift;
    if (sourceKind == 1)
        yuv.yz = plane1.SampleLevel(linearClamp, at, 0).rg;
    else
        yuv.yz = float2(plane1.SampleLevel(linearClamp, at, 0).r, plane2.SampleLevel(linearClamp, at, 0).r);
    float4 v = float4(yuv, 1);
    return float4(saturate(float3(dot(toRed, v), dot(toGreen, v), dot(toBlue, v))), 1);
}

float3 LutAt(int3 at) { return lut.Load(int4(at, 0)).rgb; }

// 四面體內插，和 FFmpeg 的 lut3d 相同
float3 ApplyLut(float3 color)
{
    float3 p = color * (lutSize - 1);
    int3 i = min((int3)p, (int)lutSize - 2);
    float3 f = p - i;
    float3 low = LutAt(i), high = LutAt(i + 1);
    float3 order;
    int3 a, b;
    if (f.r > f.g)
    {
        if (f.g > f.b) { order = f.rgb; a = int3(1, 0, 0); b = int3(1, 1, 0); }
        else if (f.r > f.b) { order = f.rbg; a = int3(1, 0, 0); b = int3(1, 0, 1); }
        else { order = f.brg; a = int3(0, 0, 1); b = int3(1, 0, 1); }
    }
    else
    {
        if (f.b > f.g) { order = f.bgr; a = int3(0, 0, 1); b = int3(0, 1, 1); }
        else if (f.b > f.r) { order = f.gbr; a = int3(0, 1, 0); b = int3(0, 1, 1); }
        else { order = f.grb; a = int3(0, 1, 0); b = int3(1, 1, 0); }
    }
    return (1 - order.x) * low + (order.x - order.y) * LutAt(i + a) + (order.y - order.z) * LutAt(i + b) + order.z * high;
}

// 依序是：曝光、對比度、色溫和色調、飽和度。中間的結果可以超出 0~1
float3 Grade(float3 color)
{
    color = ((color * exposure - 0.5) * contrast + 0.5) * balance.rgb;
    float luma = dot(color, float3(0.2126, 0.7152, 0.0722));
    return luma + (color - luma) * saturation;
}

float EllipseDistance(float2 p, float2 radius)
{
    float a = length(p / radius);
    float b = length(p / (radius * radius));
    return b < 1e-6 ? -min(radius.x, radius.y) : a * (a - 1) / b;
}

float RectDistance(float2 p, float2 extent, float radius)
{
    float2 q = abs(p) - extent + radius;
    return length(max(q, 0)) + min(max(q.x, q.y), 0) - radius;
}

float StarDistance(float2 p, float2 size)
{
    float nearest = 1e20;
    float side = 1;
    for (int i = 0; i < 10; i++)
    {
        float2 a = starPoints[i].xy * size;
        float2 b = starPoints[(i + 9) % 10].xy * size;
        float2 e = b - a;
        float2 w = p - a;
        float2 d = w - e * saturate(dot(w, e) / dot(e, e));
        nearest = min(nearest, dot(d, d));
        bool3 crossing = bool3(p.y >= a.y, p.y < b.y, e.x * w.y > e.y * w.x);
        if (all(crossing) || !any(crossing)) side = -side;
    }
    return side * sqrt(nearest);
}

// 兩個半圓加上 45 度的尖角。原本的形狀寬 1.2071、高 1.1036，尖端在原點、往上是正的
float HeartDistance(float2 p, float2 size)
{
    const float2 natural = float2(1.2071068, 1.1035534);
    float2 q = float2(abs(p.x / size.x), 0.5 - p.y / size.y) * natural;
    float d;
    if (q.x + q.y > 1)
        d = length(q - float2(0.25, 0.75)) - 0.35355339;
    else
    {
        float2 top = q - float2(0, 1);
        float2 edge = q - 0.5 * max(q.x + q.y, 0);
        d = sqrt(min(dot(top, top), dot(edge, edge))) * sign(q.x - q.y);
    }
    return d * dot(size / natural, 0.5);
}

// uv 是裁切後的畫面裡的位置。邊緣模糊以形狀的邊緣為中心，向內外淡出
float MaskCoverage(float2 uv)
{
    if (maskShape == 0) return 1;
    float2 offset = (uv - 0.5) * clipSize - maskCenter;
    float2 p = float2(
        offset.x * maskRotation.x + offset.y * maskRotation.y,
        offset.y * maskRotation.x - offset.x * maskRotation.y);
    float distance;
    if (maskShape == 1) distance = EllipseDistance(p, maskSize / 2);
    else if (maskShape == 2) distance = RectDistance(p, maskSize / 2, maskRadius);
    else if (maskShape == 3) distance = StarDistance(p, maskSize);
    else distance = HeartDistance(p, maskSize);
    return saturate(0.5 - distance / (2 * maskFeather));
}

float4 LayerPixel(Corner corner) : SV_Target
{
    float2 center = crop.xy + corner.uv * crop.zw;
    // 縮小時平均涵蓋到的所有像素，斜線和細節才不會閃爍
    float4 sum = 0;
    int2 count = (int2)taps;
    [loop] for (int y = 0; y < count.y; y++)
        [loop] for (int x = 0; x < count.x; x++)
        {
            float4 c = SampleSource(center + ((float2(x, y) + 0.5) / taps - 0.5) * footprint);
            sum += float4(c.rgb * c.a, c.a);
        }
    float alpha = sum.a / (taps.x * taps.y);
    if (alpha <= 0) return 0;
    float3 color = saturate(sum.rgb / sum.a);
    if (lutSize > 0) color += (ApplyLut(color) - color) * lutStrength;
    // 先限制範圍再乘上透明度，過亮的半透明像素才不會變得比較不透明
    color = saturate(Grade(color));
    alpha *= MaskCoverage(corner.uv);
    return float4(color * alpha, alpha);
}

// 遺失的素材
float4 BlackPixel(Corner corner) : SV_Target { return float4(0, 0, 0, 1); }

Corner ScreenVertex(uint id : SV_VertexID)
{
    Corner corner;
    corner.uv = float2((id << 1) & 2, id & 2);
    corner.position = float4(corner.uv * float2(2, -2) + float2(-1, 1), 0, 1);
    return corner;
}

// 疊在黑色上：顏色已經預乘透明度，直接使用就好
float4 OpaquePixel(Corner corner) : SV_Target
{
    return float4(plane0.SampleLevel(linearClamp, corner.uv, 0).rgb, 1);
}

// 畫布上的一個像素，疊在黑色上。超出畫布時重複邊緣的像素，編碼器要補大的部分才不會有黑邊
float3 CanvasAt(int2 at)
{
    uint width, height;
    plane0.GetDimensions(width, height);
    return plane0.Load(int3(clamp(at, 0, int2(width, height) - 1), 0)).rgb;
}

// 影片編碼用的 YUV：BT.709、有限範圍（16~235 和 16~240）
static const float3 lumaWeights = float3(0.2126, 0.7152, 0.0722);

float LumaPixel(Corner corner) : SV_Target
{
    return (16 + 219 * dot(CanvasAt((int2)corner.position.xy), lumaWeights)) / 255;
}

// 寬高各一半。取樣位置靠左，和 H.264、HEVC 的預設相同：左右是 1:2:1，上下是平均
float2 ChromaPixel(Corner corner) : SV_Target
{
    int2 at = (int2)corner.position.xy * 2;
    float3 color = 0;
    [unroll] for (int y = 0; y < 2; y++)
        color += CanvasAt(at + int2(-1, y)) + 2 * CanvasAt(at + int2(0, y)) + CanvasAt(at + int2(1, y));
    color /= 8;
    float2 difference = (color.br - dot(color, lumaWeights)) / (2 * (1 - lumaWeights.br));
    return (128 + 224 * difference) / 255;
}

float4 TransparentPixel(Corner corner) : SV_Target
{
    float4 c = plane0.SampleLevel(linearClamp, corner.uv, 0);
    return c.a <= 0 ? 0 : float4(c.rgb / c.a, c.a);
}
