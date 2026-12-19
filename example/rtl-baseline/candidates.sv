`timescale 1ns/1ps
// 单槽允许同拍出入，下游 ready 组合反馈到上游。
module elastic (
    input wire clk, reset_n, in_valid, out_ready,
    input wire [7:0] in_data,
    output wire in_ready,
    output reg out_valid,
    output reg [7:0] out_data
);
    assign in_ready = !out_valid || out_ready;
    always @(posedge clk) begin
        if (!reset_n) begin
            out_valid <= 0;
            out_data <= 0;
        end else if (in_ready) begin
            out_valid <= in_valid;
            if (in_valid) out_data <= in_data;
        end
    end
endmodule

// 与原版一样隔拍接收，但在输出等待时错误改写数据。
module faulty (
    input wire clk, reset_n, in_valid, out_ready,
    input wire [7:0] in_data,
    output wire in_ready,
    output reg out_valid,
    output reg [7:0] out_data
);
    assign in_ready = !out_valid;
    always @(posedge clk) begin
        if (!reset_n) begin
            out_valid <= 0;
            out_data <= 0;
        end else if (in_ready && in_valid) begin
            out_valid <= 1;
            out_data <= in_data;
        end else if (out_valid && out_ready) out_valid <= 0;
        else if (out_valid) out_data <= out_data ^ 8'h01;
    end
endmodule

// 双槽以本地占用量决定 ready，满槽解除背压时先出队，下一拍恢复接收。
module two_slot (
    input wire clk, reset_n, in_valid, out_ready,
    input wire [7:0] in_data,
    output wire in_ready, out_valid,
    output reg [7:0] out_data
);
    reg [7:0] spare;
    reg [1:0] used;
    assign in_ready = used != 2;
    assign out_valid = used != 0;
    wire take = in_valid && in_ready;
    wire give = out_valid && out_ready;
    always @(posedge clk) begin
        if (!reset_n) begin
            used <= 0;
            out_data <= 0;
            spare <= 0;
        end else case ({take, give})
            2'b10: begin
                if (used == 0) out_data <= in_data;
                else spare <= in_data;
                used <= used + 1'b1;
            end
            2'b01: begin
                if (used == 2) out_data <= spare;
                used <= used - 1'b1;
            end
            2'b11: out_data <= in_data;
            default: ;
        endcase
    end
endmodule

module chain (
    input wire clk, reset_n, in_valid, out_ready,
    input wire [7:0] in_data,
    output wire in_ready, out_valid,
    output wire [7:0] out_data
);
    wire mid_valid, mid_ready;
    wire [7:0] mid_data;
    elastic first(.out_valid(mid_valid), .out_ready(mid_ready), .out_data(mid_data), .*);
    elastic second(.in_valid(mid_valid), .in_ready(mid_ready), .in_data(mid_data), .*);
endmodule
